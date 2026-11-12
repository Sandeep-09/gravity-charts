// Heatmap storage codec and downsampling.
//
// One blob per symbol-minute: zlib(deflateRaw) of an Int32Array
//   [version=1, ncols, (sec, lo, n, bid[0..n), ask[0..n))...]
// where bid[i]/ask[i] is the resting size at pt = lo + i, delta-coded against the previous column
// in the same blob at the same pt (0 outside its range). Sizes are whole contracts.
import zlib from 'node:zlib';

export const HEAT_VERSION = 1;

/** cols: [{t, lo, hi, b:[[pt,size]], a:[[pt,size]]}] in one minute. Returns a Buffer. */
export function encodeMinute(cols) {
  cols = [...cols].sort((x, y) => x.t - y.t);
  let total = 2;
  for (const c of cols) total += 3 + 2 * (c.hi - c.lo + 1);
  const out = new Int32Array(total);
  out[0] = HEAT_VERSION;
  out[1] = cols.length;
  let p = 2;
  let prevLo = 0, prevN = 0, prevB = null, prevA = null;
  for (const c of cols) {
    const n = c.hi - c.lo + 1;
    const b = new Int32Array(n), a = new Int32Array(n);
    for (const [pt, sz] of c.b) { const i = pt - c.lo; if (i >= 0 && i < n) b[i] = Math.round(sz); }
    for (const [pt, sz] of c.a) { const i = pt - c.lo; if (i >= 0 && i < n) a[i] = Math.round(sz); }
    out[p++] = Math.floor((c.t % 60000) / 1000);
    out[p++] = c.lo;
    out[p++] = n;
    for (let i = 0; i < n; i++) {
      const j = c.lo + i - prevLo;
      out[p + i] = b[i] - (prevB && j >= 0 && j < prevN ? prevB[j] : 0);
      out[p + n + i] = a[i] - (prevA && j >= 0 && j < prevN ? prevA[j] : 0);
    }
    p += 2 * n;
    prevLo = c.lo; prevN = n; prevB = b; prevA = a;
  }
  return zlib.deflateRawSync(Buffer.from(out.buffer, out.byteOffset, out.byteLength), { level: 6 });
}

/** Decode into absolute columns: [{t, lo, n, b:Int32Array, a:Int32Array}]. */
export function decodeMinuteRaw(blob, minuteMs) {
  const raw = zlib.inflateRawSync(blob);
  const v = new Int32Array(raw.buffer, raw.byteOffset, raw.byteLength >> 2);
  if (v[0] !== HEAT_VERSION) throw new Error(`heat blob version ${v[0]}`);
  const ncols = v[1];
  const cols = [];
  let p = 2;
  let prev = null;
  for (let k = 0; k < ncols; k++) {
    const sec = v[p++], lo = v[p++], n = v[p++];
    const b = new Int32Array(n), a = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const j = prev ? lo + i - prev.lo : -1;
      const inPrev = prev && j >= 0 && j < prev.n;
      b[i] = v[p + i] + (inPrev ? prev.b[j] : 0);
      a[i] = v[p + n + i] + (inPrev ? prev.a[j] : 0);
    }
    p += 2 * n;
    prev = { t: minuteMs + sec * 1000, lo, n, b, a };
    cols.push(prev);
  }
  return cols;
}

/** Raw column -> API column {t, b:[[pt,size]], a:[[pt,size]]}, bids descending, asks ascending. */
export function rawToApi(c, lo = -Infinity, hi = Infinity) {
  const b = [], a = [];
  for (let i = c.n - 1; i >= 0; i--) { const pt = c.lo + i; if (c.b[i] > 0 && pt >= lo && pt <= hi) b.push([pt, c.b[i]]); }
  for (let i = 0; i < c.n; i++) { const pt = c.lo + i; if (c.a[i] > 0 && pt >= lo && pt <= hi) a.push([pt, c.a[i]]); }
  return { t: c.t, b, a };
}

/** Live column {t, lo, hi, b, a} -> raw form used by the merge/downsample path. */
export function liveToRaw(c) {
  const n = c.hi - c.lo + 1;
  const b = new Int32Array(n), a = new Int32Array(n);
  for (const [pt, sz] of c.b) { const i = pt - c.lo; if (i >= 0 && i < n) b[i] = Math.round(sz); }
  for (const [pt, sz] of c.a) { const i = pt - c.lo; if (i >= 0 && i < n) a[i] = Math.round(sz); }
  return { t: c.t, lo: c.lo, n, b, a };
}

/** Raw column -> encoder input. */
export function rawToCol(c) {
  const api = rawToApi(c);
  return { t: c.t, lo: c.lo, hi: c.lo + c.n - 1, b: api.b, a: api.a };
}

/**
 * Downsample raw base columns (ascending t) to `res` ms: each output level is the maximum size seen in
 * its window. lo/hi clip the price range. Returns API columns.
 */
export function downsample(cols, res, lo = -Infinity, hi = Infinity) {
  if (res <= 1000) return cols.map((c) => rawToApi(c, lo, hi));
  const out = [];
  let w = null, bm = null, am = null;
  const flush = () => {
    if (w === null) return;
    const b = [...bm].sort((x, y) => y[0] - x[0]);
    const a = [...am].sort((x, y) => x[0] - y[0]);
    out.push({ t: w, b, a });
  };
  for (const c of cols) {
    const cw = Math.floor(c.t / res) * res;
    if (cw !== w) { flush(); w = cw; bm = new Map(); am = new Map(); }
    for (let i = 0; i < c.n; i++) {
      const pt = c.lo + i;
      if (pt < lo || pt > hi) continue;
      const bv = c.b[i], av = c.a[i];
      if (bv > 0 && !(bm.get(pt) >= bv)) bm.set(pt, bv);
      if (av > 0 && !(am.get(pt) >= av)) am.set(pt, av);
    }
  }
  flush();
  return out;
}

/** Merge new columns into a stored minute. overwrite=true lets new columns replace existing ones at the same t. */
export function mergeMinute(existingBlob, minuteMs, newCols, overwrite) {
  const byT = new Map();
  if (existingBlob) {
    try {
      for (const c of decodeMinuteRaw(existingBlob, minuteMs)) byT.set(c.t, rawToCol(c));
    } catch { /* corrupt blob: rebuild from the new columns */ }
  }
  let changed = false;
  for (const c of newCols) {
    if (!overwrite && byT.has(c.t)) continue;
    byT.set(c.t, c);
    changed = true;
  }
  return changed ? encodeMinute([...byT.values()]) : null;
}
