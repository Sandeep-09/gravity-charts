// The numbers an alert on pulling, stacking or absorption is judged by, all from one moment of the engine's
// clock: what rests at each price, and what traded, was added and was pulled there. It decides nothing.
import { FlowWindows } from './flow.js';
import { VIEW_ARGS } from './views.js';

const r2 = (x) => Math.round(x * 100) / 100;

/** Traded size per price over the same windows as pulling/stacking; runs only while somebody asks. */
export class TradeWindows {
  constructor(settings) { this.s = settings; this.w = null; this.since = null; this.used = 0; }
  use(now, wall = Date.now()) { if (!this.w) { this.w = new FlowWindows(this.s); this.w.advance(now); this.since = now; } this.used = wall; }
  expire(wall = Date.now()) { if (this.w && wall - this.used > this.s.depthKeepMs) { this.w = null; this.since = null; } }
  push(now, bid, pt, qty) { this.w?.push(now, bid, pt, qty); }
  advance(now) { this.w?.advance(now); }
  clear(now) { if (this.w) { this.w.clear(); this.since = now; } }
}

export function alertsView(eng) {
  const s = eng.s, windows = s.flowWindowsMs, tw = eng.tradeWin;
  tw.use(eng.now);
  const out = { t: eng.now || null, ready: !!eng.known, windows, since: tw.since, range: null, b: [], a: [] };
  if (!eng.known) return out;
  const [lo, hi] = eng.nearTouch(), flow = eng.flow.rows(lo, hi), traded = tw.w.rows();
  for (const k of ['b', 'a']) for (const [pt, , , , , t30] of traded[k]) if (t30 > 0) out.range = out.range ? [Math.min(out.range[0], pt), Math.max(out.range[1], pt)] : [pt, pt];
  for (const k of ['b', 'a']) {
    const side = eng.side(k === 'b'), rows = new Map();
    const row = (pt) => { let r = rows.get(pt); if (!r) { const L = side.get(pt); rows.set(pt, (r = [pt, r2(typeof L === 'number' ? L : (L || []).reduce((n, o) => n + Math.max(0, o.disp - o.since), 0)), 0, 0, 0, 0, 0, 0, 0, 0, 0])); } return r; };
    for (const x of traded[k]) if (x[0] >= lo && x[0] <= hi) { const r = row(x[0]); r[2] = x[1]; r[3] = x[3]; r[4] = x[5]; }
    for (const x of flow[k]) { const r = row(x[0]); for (let i = 1; i < 7; i++) r[4 + i] = x[i]; }
    out[k] = [...rows.values()].sort((x, y) => (k === 'b' ? y[0] - x[0] : x[0] - y[0]));
  }
  return out;
}
VIEW_ARGS.alerts = () => ({});
