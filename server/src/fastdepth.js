// Allocation-light scanner for depth_diff / checkpoint lines. A full re-upsert diff of the NQ book is
// ~500 KB of JSON with ~3,500 levels; JSON.parse of every one dominated ingest CPU. This reads only
// key, price, size and order_count_reported per level. Order queues are kept as offsets into one
// copy of the line and decoded lazily (only /api/book?orders=1 needs them). Any unexpected shape
// returns false so the caller falls back to JSON.parse — correctness never depends on the fast path.
//
// maxIdx (heat-only backfill): rows at index >= maxIdx are skipped with a native scan and never
// stored. Row indexes are absolute, so the stored prefix of each side is still exactly the book's.

const UPSERT = Buffer.from('"upsert":{');
const DELETED = Buffer.from('"deleted":[');
const BOOK = Buffer.from('"book":{');
const BOOK_UNKNOWN = Buffer.from('"book_known":false');
const LEVEL_END = Buffer.from(']}'); // "orders":[...] is the last field of a level

const Q = 34, COLON = 58, COMMA = 44, LB = 123, RB = 125, LS = 91, RS = 93;

// Scratch results (no per-level allocation).
let nv = 0, ne = 0;                                     // num()
let lPrice = NaN, lSize = NaN, lCount = -1, lOs = -1, lOe = -1, lEnd = 0; // level()

function num(buf, p, end) {
  let i = p, neg = false;
  if (buf[i] === 45) { neg = true; i++; }
  let v = 0, digits = 0;
  while (i < end) { const c = buf[i]; if (c < 48 || c > 57) break; v = v * 10 + (c - 48); i++; digits++; }
  if (!digits) return false;
  if (buf[i] === 46) {
    i++;
    let f = 0, scale = 1;
    while (i < end) { const c = buf[i]; if (c < 48 || c > 57) break; f = f * 10 + (c - 48); scale *= 10; i++; }
    v += f / scale;
  }
  if (buf[i] === 101 || buf[i] === 69) { // exponent: rare, defer to Number()
    let j = i + 1;
    if (buf[j] === 43 || buf[j] === 45) j++;
    while (j < end && buf[j] >= 48 && buf[j] <= 57) j++;
    const x = Number(buf.latin1Slice(p, j));
    if (!Number.isFinite(x)) return false;
    nv = x; ne = j;
    return true;
  }
  nv = neg ? -v : v; ne = i;
  return true;
}

/** Scan one level object at buf[p] === '{' into the scratch variables. */
function level(buf, p, end) {
  if (buf[p] !== LB) return false;
  p++;
  lPrice = NaN; lSize = NaN; lCount = -1; lOs = -1; lOe = -1;
  for (;;) {
    if (buf[p] === RB) { lEnd = p + 1; return true; }
    if (buf[p] !== Q) return false;
    const ke = buf.indexOf(Q, p + 1);
    if (ke < 0 || ke >= end || buf[ke + 1] !== COLON) return false;
    const k0 = buf[p + 1], klen = ke - p - 1;
    let v = ke + 2;
    const c = buf[v];
    if (c === LS) {                                   // "orders":[{...},...] — flat objects, no nested arrays
      const close = buf.indexOf(RS, v);
      if (close < 0 || close >= end) return false;
      if (k0 === 111) { lOs = v; lOe = close + 1; }  // 'o'rders
      v = close + 1;
    } else if (c === LB) {
      return false;                                   // nested object: not expected here
    } else if (c === Q) {
      const se = buf.indexOf(Q, v + 1);
      if (se < 0 || se >= end) return false;
      v = se + 1;
    } else if (c === 116 || c === 102 || c === 110) { // true / false / null
      while (v < end && buf[v] !== COMMA && buf[v] !== RB) v++;
    } else {
      if (!num(buf, v, end)) return false;
      if (k0 === 112 && klen === 5) lPrice = nv;              // price
      else if (k0 === 115 && klen === 4) lSize = nv;          // size
      else if (k0 === 111 && klen === 20) lCount = nv;        // order_count_reported
      v = ne;
    }
    if (buf[v] === COMMA) p = v + 1;
    else if (buf[v] === RB) p = v;
    else return false;
  }
}

/**
 * Scan a {"bid:N": level, ...} container at buf[p] === '{' and push [isBid, idx, price, size, count, os, oe]
 * per stored level into ops. Returns the position after the closing '}' or -1.
 */
function container(buf, p, end, ops, maxIdx) {
  if (buf[p] !== LB) return -1;
  p++;
  if (buf[p] === RB) return p + 1;
  for (;;) {
    if (buf[p] !== Q) return -1;
    const s0 = buf[p + 1];
    if ((s0 !== 98 && s0 !== 97) || buf[p + 4] !== COLON) return -1; // "bid:" / "ask:"
    let idx = 0, i = p + 5, d = 0;
    while (buf[i] >= 48 && buf[i] <= 57) { idx = idx * 10 + (buf[i] - 48); i++; d++; }
    if (!d || buf[i] !== Q || buf[i + 1] !== COLON || buf[i + 2] !== LB) return -1;
    if (idx >= maxIdx) {
      const o = buf.indexOf(LS, i + 2), c = buf.indexOf(RB, i + 2);
      if (o < 0 || c < 0 || c < o) return -1;           // no order queue: LEVEL_END would match a later level
      const q = buf.indexOf(LEVEL_END, o);
      if (q < 0 || q >= end) return -1;
      p = q + 2;
    } else {
      if (!level(buf, i + 2, end) || !(lPrice > 0) || Number.isNaN(lSize)) return -1;
      ops.push(s0 === 98, idx, lPrice, lSize, lCount, lOs, lOe);
      p = lEnd;
    }
    if (buf[p] === COMMA) { p++; continue; }
    if (buf[p] === RB) return p + 1;
    return -1;
  }
}

function apply(book, ops, buf, s, e, keepOrders) {
  // One copy of the line backs the lazily decoded order queues of every level it set.
  let src = null, base = 0;
  if (keepOrders) { src = Buffer.from(buf.subarray(s, e)); base = s; }
  for (let i = 0; i < ops.length; i += 7) {
    const os = ops[i + 5];
    book.setFast(ops[i], ops[i + 1], ops[i + 2], ops[i + 3], ops[i + 4], src && os >= 0 ? src : null, os - base, ops[i + 6] - base);
  }
}

/** Scan a depth_diff line: {ops, dels} (dels null when empty), or null when the caller must use JSON.parse. */
export function scanDiff(buf, s, e, maxIdx = Infinity) {
  const u = buf.indexOf(UPSERT, s);
  if (u < 0 || u >= e) return null;
  if (buf.subarray(s, u).indexOf(DELETED) >= 0) return null; // the scan below only finds a list after the upserts
  const ops = [];
  const end = container(buf, u + UPSERT.length - 1, e, ops, maxIdx);
  if (end < 0) return null;
  let dels = null;
  const d = buf.indexOf(DELETED, end);
  if (d >= 0 && d < e) {
    let p = d + DELETED.length;
    while (buf[p] !== RS) {
      if (buf[p] !== Q) return null;
      const q = buf.indexOf(Q, p + 1);
      if (q < 0 || q >= e) return null;
      (dels || (dels = [])).push(buf.latin1Slice(p + 1, q));
      p = q + 1;
      if (buf[p] === COMMA) p++;
      else if (buf[p] !== RS) return null;
    }
  }
  return { ops, dels };
}

/** Apply a depth_diff line to the book. Returns false when the caller must fall back to JSON.parse. */
export function fastDiff(buf, s, e, book, ms, keepOrders, maxIdx = Infinity) {
  const r = scanDiff(buf, s, e, maxIdx);
  if (!r) return false;
  apply(book, r.ops, buf, s, e, keepOrders);
  if (r.dels) for (const k of r.dels) book.deleteKey(k);
  book.touch(ms);
  return true;
}

/** Scan a checkpoint line: its ops, null to fall back, 'skip' when book_known is false. */
export function scanCheckpoint(buf, s, e, maxIdx = Infinity) {
  const unk = buf.indexOf(BOOK_UNKNOWN, s);
  if (unk >= 0 && unk < e) return 'skip';
  const b = buf.indexOf(BOOK, s);
  if (b < 0 || b >= e) return null;
  const ops = [];
  return container(buf, b + BOOK.length - 1, e, ops, maxIdx) < 0 ? null : ops;
}

/** Apply a checkpoint line (full resync). Returns false to fall back; 'skip' when book_known is false. */
export function fastCheckpoint(buf, s, e, book, ms, keepOrders, maxIdx = Infinity) {
  const ops = scanCheckpoint(buf, s, e, maxIdx);
  if (ops === 'skip') return 'skip';
  if (!ops) return false;
  book.clear();
  apply(book, ops, buf, s, e, keepOrders);
  book.known = true;
  book.touch(ms);
  return true;
}
