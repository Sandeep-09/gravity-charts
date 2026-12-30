// Depth counting only orders between two sizes, and distance-weighted depth with its imbalance. Both are worked
// out when asked. History is kept in memory for the few filters in use and forgotten some minutes after the
// last use; nothing is recorded for filters nobody looks at.
import { VIEW_ARGS } from './views.js';

const r2 = (x) => Math.round(x * 100) / 100;
const r4 = (x) => Math.round(x * 1e4) / 1e4;
const maxOf = (max) => max ?? Infinity;

/** Rows [pt, size, orders], best first, within `ticks` of the touch. */
export function filteredDepth(eng, { min, max }, ticks) {
  const hi = maxOf(max), { b, a } = eng.touch(), out = { b: [], a: [] };
  for (const [k, bid, best] of [['b', true, b], ['a', false, a]]) {
    const side = eng.side(bid);
    for (let d = 0; best !== null && d <= ticks; d++) {
      const pt = bid ? best - d : best + d, L = side.get(pt);
      if (!L) continue;
      let size = 0, n = 0;
      for (const o of L) { const q = o.disp - o.since; if (q > 0 && q >= min && q <= hi) { size += q; n++; } }
      if (n) out[k].push([pt, r2(size), n]);
    }
  }
  return out;
}

/** Weight 1 at the mid price falling evenly to 0 at `ticks` from it. Null while a side is empty. */
export function liquidity(eng, { min, max }, ticks) {
  const { b, a } = eng.touch();
  if (b === null || a === null || !eng.known) return null;
  const mid = (a + b) / 2, hi = maxOf(max), sum = [0, 0];
  for (const [i, bid, best] of [[0, true, b], [1, false, a]]) {
    const side = eng.side(bid);
    for (let d = 0; ; d++) {
      const pt = bid ? best - d : best + d, w = 1 - Math.abs(pt - mid) / ticks;
      if (w <= 0) break;
      const L = side.get(pt);
      if (L === undefined) continue;
      if (typeof L === 'number') sum[i] += L * w;       // a feed with sizes per price only
      else for (const o of L) { const q = o.disp - o.since; if (q > 0 && q >= min && q <= hi) sum[i] += q * w; }
    }
  }
  const total = sum[0] + sum[1];
  return { bid: r2(sum[0]), ask: r2(sum[1]), imb: total > 0 ? r4((sum[0] - sum[1]) / total) : null };
}

const LIVE_MS = 3000;     // a watched filter is touched far more often than this

export class DepthHistory {
  constructor(settings, liqTicks) { this.s = settings; this.liqTicks = liqTicks; this.map = new Map(); this.colT = 0; }

  /** Say that a filter is in use. Null when every place is taken by filters being watched right now. */
  use(type, { min, max }, wall = Date.now()) {
    const key = `${type}:${min}:${max}`;
    let f = this.map.get(key);
    if (!f) {
      const same = [...this.map.values()].filter((x) => x.type === type);
      if (same.length >= this.s.depthMaxFilters) {
        const old = same.reduce((x, y) => (y.used < x.used ? y : x));
        if (wall - old.used < LIVE_MS) return null;
        this.map.delete(old.key);
      }
      this.map.set(key, (f = { key, type, args: { min, max }, cols: [], head: 0, since: null }));
    }
    f.used = wall;
    return f;
  }
  expire(wall = Date.now()) { for (const [k, f] of this.map) if (wall - f.used > this.s.depthKeepMs) this.map.delete(k); }

  /** Called before the book changes at `now`, so a column holds the book as it stood when its time ended. */
  clock(eng, now) {
    const t = Math.floor(now / this.s.depthColMs) * this.s.depthColMs;
    if (t === this.colT) return;
    const was = this.colT; this.colT = t;
    if (!was || !eng.known) return;
    for (const f of this.map.values()) {
      if (f.type === 'depth') this._push(f, was, pack(filteredDepth(eng, f.args, this.s.depthTicks)));
      else { const x = liquidity(eng, f.args, this.liqTicks); if (x) this._push(f, was, x); }
    }
  }

  /** What follows does not continue what came before. */
  gap(now) { for (const f of this.map.values()) if (f.cols.length > f.head) this._push(f, Math.floor(now / this.s.depthColMs) * this.s.depthColMs, null); }

  _push(f, t, v) {
    f.since ??= t;
    f.cols.push({ t, v });
    const max = f.type === 'depth' ? this.s.depthHistoryCols : this.s.liqPoints;
    if (f.cols.length - f.head > max) f.cols[f.head++] = undefined;
    if (f.head > 512 && f.head * 2 > f.cols.length) { f.cols = f.cols.slice(f.head); f.head = 0; }
  }

  /** Columns in [from, to]; wider ones hold the largest size seen at each price. */
  depth(f, { from, to, resMs, lo = -Infinity, hi = Infinity }) {
    const out = [];
    let cur = null;
    for (let i = f.head; i < f.cols.length; i++) {
      const c = f.cols[i], t = Math.floor(c.t / resMs) * resMs;
      if (t < Math.floor(from / resMs) * resMs || t > to) continue;
      if (!c.v) { out.push({ t: c.t, gap: true }); cur = null; continue; }
      if (!cur || cur.t !== t) out.push(cur = { t, b: new Map(), a: new Map() });
      for (let n = 1, nb = c.v[0]; n < c.v.length; n += 2, nb--) {
        const pt = c.v[n], side = nb > 0 ? cur.b : cur.a;
        if (pt >= lo && pt <= hi && !(side.get(pt) >= c.v[n + 1])) side.set(pt, c.v[n + 1]);
      }
    }
    return out.map((c) => (c.gap ? c : { t: c.t, b: [...c.b].sort((x, y) => y[0] - x[0]), a: [...c.a].sort((x, y) => x[0] - y[0]) }));
  }

  points(f, { from, to }) { return f.cols.slice(f.head).filter((c) => c.t >= from && c.t <= to).map((c) => (c.v ? [c.t, c.v.bid, c.v.ask, c.v.imb] : [c.t, null, null, null])); }
}

function pack({ b, a }) {
  const v = new Float32Array(1 + (b.length + a.length) * 2);
  let i = 0; v[i++] = b.length;
  for (const rows of [b, a]) for (const r of rows) { v[i++] = r[0]; v[i++] = r[1]; }
  return v;
}

export const depthView = (eng, args) => ({ t: eng.now || null, ready: !!eng.known, ...filteredDepth(eng, args, args.ticks) });
export const liquidityView = (eng, args) => ({ t: eng.now || null, ready: !!eng.known, ticks: eng.depth.liqTicks, ...(liquidity(eng, args, eng.depth.liqTicks) || { bid: null, ask: null, imb: null }) });

function sizes(q) {
  const num = (v, def, name) => { if (v === undefined || v === null || v === '') return def; const n = Number(v); if (!Number.isFinite(n) || n < 0) throw new Error(`bad ${name}`); return n; };
  const min = num(q.min, 0, 'min'), max = num(q.max, null, 'max');
  if (max !== null && max < min) throw new Error('max is below min');
  return { min, max };
}
VIEW_ARGS.depth = (q, estimate) => {
  if (estimate) throw new Error('a size filter needs order IDs, which this feed does not have');
  const ticks = Number(q.ticks || 40);
  if (!Number.isFinite(ticks)) throw new Error('bad ticks');
  return { ...sizes(q), ticks: Math.min(500, Math.max(1, Math.floor(ticks))) };
};
VIEW_ARGS.liquidity = (q, estimate) => {
  const f = sizes(q);
  if (estimate && (f.min > 0 || f.max !== null)) throw new Error('a size filter needs order IDs, which this feed does not have');
  return f;
};
