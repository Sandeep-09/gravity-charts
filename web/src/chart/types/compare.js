// Other symbols drawn over the price. Each starts at 0% at the left edge of the view, on the main symbol's axis.
import { T } from '../theme.js';

export const COMPARE_COLORS = ['line1', 'line2', 'line4', 'line5', 'line6', 'line3'];
export const MAX_COMPARE = COMPARE_COLORS.length;

/** Last close of `other` at or before each bar in [a, b]; null before its first bar. */
export function alignCloses(bars, other, a, b) {
  const out = [], n = other.length;
  let lo = 0, hi = n;
  const t0 = bars[a]?.t;
  while (lo < hi) { const m = (lo + hi) >> 1; if (other[m].t <= t0) lo = m + 1; else hi = m; }
  let j = lo - 1;
  for (let i = a; i <= b; i++) {
    while (j + 1 < n && other[j + 1].t <= bars[i].t) j++;
    out.push(j >= 0 && Number.isFinite(other[j].c) ? other[j].c : null);
  }
  return out;
}
/** Closes as change from their first value, placed on the main axis: base × close / first. */
export function comparePrices(closes, base) {
  const first = closes.find(v => v > 0);
  return closes.map(v => v == null || !(first > 0) ? null : base * v / first);
}
/** Change in percent since the first value. */
export function compareChange(closes, k = closes.length - 1) {
  const first = closes.find(v => v > 0);
  return first > 0 && closes[k] != null ? (closes[k] - first) / first * 100 : null;
}

/** Holds the series of the compared symbols of one chart. */
export class CompareSet {
  constructor(ch, hub) { this.ch = ch; this.hub = hub; this.held = []; this.cache = null; }
  get list() { return this.ch.s.compare || []; }
  /** Match the held series to the settings; `keep` false drops everything (the chart is closing). */
  sync(keep = true) {
    const { ch, hub } = this, want = keep ? this.list.filter(c => c.root !== ch.s.root) : [], old = this.held;
    // take the new series before giving up the old ones, so a shared one stays loaded
    this.held = want.map(c => {
      hub.subscribe(c.root);
      const series = hub.getSeries(c.root, ch.s.tf), changed = () => { this.cache = null; ch.invalidate(); ch.legend?.updateThrottled(); };
      return { root: c.root, series, offs: ['reset', 'prepend', 'update'].map(ev => series.on(ev, changed)) };
    });
    for (const h of old) { for (const f of h.offs) f(); h.series.release(); hub.unsubscribe(h.root); }
    this.cache = null;
  }
  /** Lines for the bars [a, b]: [{ root, color, prices, closes }]. */
  lines(a, b) {
    const { ch } = this, bars = ch.bars;
    if (!this.held.length || b < a || !bars[a]) return [];
    const key = [a, b, bars.length, bars[a].t, bars[a].c].join();
    if (this.cache?.key === key) return this.cache.out;
    const out = this.held.map(h => {
      const sb = h.series.bars;
      if (h.series.ready && sb.length && sb[0].t > bars[a].t) h.series.loadMore(b - a + 1);
      const closes = alignCloses(bars, sb, a, b), k = this.list.findIndex(c => c.root === h.root);
      return { root: h.root, color: this.list[k]?.color || COMPARE_COLORS[Math.max(0, k) % MAX_COMPARE], closes, prices: comparePrices(closes, bars[a].c) };
    });
    this.cache = { key, out };
    return out;
  }
  range(a, b) {
    let lo = Infinity, hi = -Infinity;
    for (const l of this.lines(a, b)) for (const v of l.prices) if (v != null) { if (v < lo) lo = v; if (v > hi) hi = v; }
    return hi >= lo ? [lo, hi] : null;
  }
  draw(ctx, p, a, b) {
    const { ch } = this;
    for (const l of this.lines(a, b)) {
      ctx.strokeStyle = T[l.color]; ctx.lineWidth = 1.5; ctx.lineJoin = 'round'; ctx.beginPath();
      let open = false;
      l.prices.forEach((v, k) => { if (v == null) { open = false; return; } const x = ch.xAt(a + k), y = ch.y(p, v); if (open) ctx.lineTo(x, y); else ctx.moveTo(x, y); open = true; });
      ctx.stroke();
    }
  }
}
