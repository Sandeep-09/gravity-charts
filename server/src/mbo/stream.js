// Turns recorded lines into engine calls: keeps the sequence honest (duplicates, gaps, reconnects,
// snapshots) and passes on only the price levels whose queue really changed.
import { sniffType, sniffReceived, T_TRADE, T_DIFF, T_PDIFF, T_CHECKPOINT, T_SEG_END } from '../lines.js';
import { scanDiff, scanCheckpoint } from '../fastdepth.js';
import { MboEngine } from './engine.js';

const HEADER = 600;
const SEQ = Buffer.from('"seq":'), SESSION = Buffer.from('"session":"');
const MAX_ROW = 100000;

function sniffSeq(head) {
  const p = head.indexOf(SEQ);
  if (p < 0) return 0;
  let v = 0;
  for (let i = p + SEQ.length; i < head.length; i++) { const c = head[i]; if (c < 48 || c > 57) break; v = v * 10 + (c - 48); }
  return v;
}

class Side {
  constructor() { this.rows = []; this.refs = new Map(); this.bytes = new Map(); }
}

export class MboStream {
  constructor({ tick, settings, onEvent, onColumn }) {
    this.inv = 1 / tick;
    this.s = settings;
    this.engine = new MboEngine({ settings, onEvent, onColumn });
    this.session = null; this.lastSeq = 0; this.lastMs = 0;
    this.ignoreSeqGaps = false; this.segmentEnded = false;
    this.stats = { lines: 0, trades: 0, depth: 0, checkpoints: 0, routineCheckpoints: 0, duplicates: 0, gaps: 0, missing: 0, malformed: 0, crossed: 0, partialQueues: 0, slowPath: 0 };
    this._clearRows();
  }

  _clearRows() { this.bid = new Side(); this.ask = new Side(); }

  reset(reason, ms = this.lastMs) {
    this._clearRows();
    this.engine.reset(reason, ms);
  }

  /** A break the lines themselves cannot show: another file, a failed read, a restarted reader. */
  reconnect() {
    this.session = null; this.lastSeq = 0;
    if (this.stats.lines) this.reset('reconnect');
  }

  line(buf, s, e) {
    const st = this.stats;
    st.lines++;
    const ms = sniffReceived(buf, s, e);
    if (!this._sequence(buf, s, e, ms)) return;
    if (ms > 0) {
      if (this.lastMs && ms - this.lastMs > this.s.timeGapMs) { st.gaps++; this.reset('gap', ms); }
      if (ms > this.lastMs) this.lastMs = ms;
      this.engine.clock(ms);
    }
    const type = sniffType(buf, s, e);
    try {
      if (type === T_TRADE) this._trade(JSON.parse(buf.toString('utf8', s, e)));
      else if (type === T_DIFF) this._diff(buf, s, e);
      else if (type === T_PDIFF) this._priceDiff(JSON.parse(buf.toString('utf8', s, e)).data);
      else if (type === T_CHECKPOINT) this._checkpoint(buf, s, e);
      else if (type === T_SEG_END) this.segmentEnded = true;
    } catch (err) {
      st.malformed++; this.lastError = String(err.message || err);
      this.reset('gap');                             // whatever this line said is lost
    }
  }

  /** False when the line must be ignored. A missing number is a gap; a number seen before is a duplicate or late. */
  _sequence(buf, s, e, ms) {
    const head = buf.subarray(s, Math.min(e, s + HEADER)); // never search on into later lines
    const p = head.indexOf(SESSION);
    if (p >= 0) {
      const a = p + SESSION.length, z = head.indexOf(34, a);
      const n = z - a;
      if (n > 0 && (!this.session || n !== this.session.length || head.compare(this.session, 0, n, a, z) !== 0)) {
        const had = this.session;
        this.session = Buffer.from(head.subarray(a, z)); this.lastSeq = 0;
        if (had) this.reset('reconnect', Math.max(ms, this.lastMs));
      }
    }
    const seq = sniffSeq(head);
    if (!seq) return true;
    const st = this.stats;
    if (seq <= this.lastSeq) { st.duplicates++; return false; }
    if (this.lastSeq && seq !== this.lastSeq + 1 && !this.ignoreSeqGaps) {
      st.gaps++; st.missing += seq - this.lastSeq - 1;
      // A recorder that does not number its lines one by one would look like an endless gap.
      if (st.gaps > 50 && st.gaps > st.lines / 50) this.ignoreSeqGaps = true;
      this.reset('gap', Math.max(ms, this.lastMs));
    }
    this.lastSeq = seq;
    return true;
  }

  _trade(ev) {
    const d = ev.data;
    if (!d || ev.replay === true) return;
    const price = +d.price, size = +(d.volume_float ?? d.volume), ts = +(d.source_at_ms || ev.received_at_ms);
    if (!(price > 0) || !(size > 0) || !(ts > 0)) return;
    this.stats.trades++;
    this.engine.trade({ ts, pt: Math.round(price * this.inv), size, side: d.is_ask_tick ? 1 : -1, agg: d.aggregate_exchange_order_id, oid: d.exchange_order_id });
  }

  // ---------------- levels ----------------
  _pt(price) { return Math.round(price * this.inv); }

  /** Pass a level on with its parsed queue. */
  _level(bid, pt, rows, count) {
    const complete = !(count > rows.length);
    if (!complete) this.stats.partialQueues++;
    this.engine.level(bid, pt, rows, complete);
  }

  /** Remember the queue bytes at a price; true when they are the same as last time. */
  _sameBytes(side, pt, buf, os, oe) {
    const n = oe - os;
    let c = side.bytes.get(pt);
    if (c && c.n === n && c.b.compare(buf, os, oe, 0, n) === 0) return true;
    if (!c || c.b.length < n) side.bytes.set(pt, (c = { b: Buffer.allocUnsafeSlow(Math.max(64, Math.ceil(n * 1.25))), n: 0 }));
    buf.copy(c.b, 0, os, oe); c.n = n;
    return false;
  }

  _unref(side, pt, freed) {
    const n = side.refs.get(pt) - 1;
    if (n > 0) side.refs.set(pt, n); else { side.refs.delete(pt); freed.add(pt); }
  }

  _setRow(side, idx, pt, freed) {
    if (idx > MAX_ROW) return;
    while (side.rows.length <= idx) side.rows.push(null);
    const old = side.rows[idx];
    if (old === pt) return;
    if (old !== null) this._unref(side, old, freed);
    if (pt !== null) side.refs.set(pt, (side.refs.get(pt) || 0) + 1);
    side.rows[idx] = pt;
  }

  /** ops: [isBid, idx, price, size, count, os, oe, ...] with queue offsets into buf. */
  _applyRows(ops, dels, buf) {
    const freed = { bid: new Set(), ask: new Set() };
    for (let i = 0; i < ops.length; i += 7) {
      const k = ops[i] ? 'bid' : 'ask';
      this._setRow(this[k], ops[i + 1], ops[i + 3] > 0 ? this._pt(ops[i + 2]) : null, freed[k]);
    }
    for (const key of dels || []) {
      const k = key.startsWith('bid:') ? 'bid' : key.startsWith('ask:') ? 'ask' : null, idx = +key.slice(4);
      if (k && idx < this[k].rows.length) this._setRow(this[k], idx, null, freed[k]);
    }
    for (const k of ['bid', 'ask']) {
      const side = this[k];
      while (side.rows.length && side.rows[side.rows.length - 1] === null) side.rows.length--;
      for (const pt of freed[k]) if (!side.refs.has(pt)) { side.bytes.delete(pt); this.engine.level(k === 'bid', pt, []); }
    }
    for (let i = 0; i < ops.length; i += 7) {
      if (!(ops[i + 3] > 0)) continue;
      if (ops[i + 5] < 0) { this.stats.partialQueues++; continue; }
      const bid = ops[i], side = bid ? this.bid : this.ask, pt = this._pt(ops[i + 2]);
      if (this._sameBytes(side, pt, buf, ops[i + 5], ops[i + 6])) continue;
      this._level(bid, pt, JSON.parse(buf.latin1Slice(ops[i + 5], ops[i + 6])), ops[i + 4]);
    }
  }

  /** The same operations from parsed JSON, for any line the byte scanner refuses. */
  static opsOf(map) {
    const ops = [], parts = [];
    let at = 0;
    for (const key in map) {
      const lv = map[key], q = lv?.orders ? Buffer.from(JSON.stringify(lv.orders)) : null;
      ops.push(key.startsWith('bid'), +key.slice(4), +lv?.price, +lv?.size || 0, lv?.order_count_reported ?? -1, q ? at : -1, q ? at + q.length : -1);
      if (q) { parts.push(q); at += q.length; }
    }
    return { ops, buf: Buffer.concat(parts) };
  }

  _diff(buf, s, e) {
    this.stats.depth++;
    const r = scanDiff(buf, s, e);
    if (r) return this._applyRows(r.ops, r.dels, buf);
    this.stats.slowPath++;
    const d = JSON.parse(buf.toString('utf8', s, e)).data;
    if (!d) return;
    const x = MboStream.opsOf(d.upsert || {});
    this._applyRows(x.ops, Array.isArray(d.deleted) ? d.deleted : null, x.buf);
  }

  _priceDiff(d) {
    if (!d) return;
    this.stats.depth++;
    for (const k of ['bid', 'ask']) if (this[k].rows.length) { this[k].rows = []; this[k].refs = new Map(); }
    const each = (key, lv) => {
      const k = key.startsWith('bid@') ? 'bid' : key.startsWith('ask@') ? 'ask' : null;
      if (!k) return;
      const price = lv?.price !== undefined ? +lv.price : +key.slice(4);
      if (!Number.isFinite(price)) return;
      const pt = this._pt(price), size = lv ? +lv.size : 0;
      this[k].bytes.delete(pt);
      if (size > 0 && !Array.isArray(lv.orders)) { this.stats.partialQueues++; return; }
      this._level(k === 'bid', pt, size > 0 ? lv.orders : [], size > 0 ? lv.order_count_reported ?? -1 : 0);
    };
    for (const key in d.upsert || {}) each(key, d.upsert[key]);
    if (Array.isArray(d.deleted)) for (const key of d.deleted) if (typeof key === 'string') each(key, null);
  }

  // ---------------- snapshots ----------------
  /**
   * The recorder writes a full book every few seconds. When it repeats exactly what we already hold it proves
   * nothing was lost, and ages carry on. Any difference means updates are missing: ages start again.
   */
  _checkpoint(buf, s, e) {
    let ops = scanCheckpoint(buf, s, e), src = buf;
    if (ops === 'skip') return;
    if (!ops) {
      this.stats.slowPath++;
      const d = JSON.parse(buf.toString('utf8', s, e)).data;
      if (!d || !d.book || d.book_known === false) return;
      const x = MboStream.opsOf(d.book);
      ops = x.ops; src = x.buf;
    }
    this.stats.checkpoints++;
    let bb = -Infinity, ba = Infinity;
    for (let i = 0; i < ops.length; i += 7) if (ops[i + 3] > 0) {
      const pt = this._pt(ops[i + 2]);
      if (ops[i]) { if (pt > bb) bb = pt; } else if (pt < ba) ba = pt;
    }
    if (bb >= ba) {                                  // buyers above sellers: not a book to build on
      this.stats.crossed++;
      return this.reset('crossed-snapshot');
    }
    const eng = this.engine;
    if (eng.known && this._agrees(ops, src)) { this.stats.routineCheckpoints++; this._clearRows(); this._index(ops, src); return; }
    if (eng.known || !eng.lastReset) this.reset(eng.known ? 'snapshot' : 'start');
    else this._clearRows();                          // the gap was already reported
    eng.begin(this.lastMs);
    this._applyRows(ops, null, src);
    eng.end();
  }

  _agrees(ops, buf) {
    const eng = this.engine;
    const seen = new Set();
    for (let i = 0; i < ops.length; i += 7) {
      if (!(ops[i + 3] > 0) || ops[i + 5] < 0) continue;
      const pt = this._pt(ops[i + 2]), c = (ops[i] ? this.bid : this.ask).bytes.get(pt), n = ops[i + 6] - ops[i + 5];
      seen.add(pt * 2 + (ops[i] ? 1 : 0));
      if (c && c.n === n && c.b.compare(buf, ops[i + 5], ops[i + 6], 0, n) === 0) continue;
      if (eng.limit !== Infinity && !eng.side(ops[i]).has(pt)) continue; // dropped on purpose
      const rows = JSON.parse(buf.latin1Slice(ops[i + 5], ops[i + 6]));
      if (ops[i + 4] > rows.length) continue;        // a partial queue cannot be compared
      if (!eng.matches(ops[i], pt, rows)) return false;
    }
    return eng.limit !== Infinity || seen.size === eng.bids.size + eng.asks.size;
  }

  /** Rebuild the row index and the byte cache from a snapshot the engine already agrees with. */
  _index(ops, buf) {
    const freed = new Set();
    for (let i = 0; i < ops.length; i += 7) {
      const side = ops[i] ? this.bid : this.ask, pt = ops[i + 3] > 0 ? this._pt(ops[i + 2]) : null;
      this._setRow(side, ops[i + 1], pt, freed);
      if (pt !== null && ops[i + 5] >= 0) this._sameBytes(side, pt, buf, ops[i + 5], ops[i + 6]);
    }
  }
}
