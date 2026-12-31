// TPO as a chart type: one profile per session from the loaded bars, drawn by the Market Profile renderer.
import { T, font } from '../theme.js';
import { drawMarketProfiles } from '../market-profile-renderer.js';
import { niceSize } from './builders.js';

const BRACKET = 30, SESSIONS = 10;
let build = null, loading = null;
// the indicator library loads after the first candles, so the profile maths comes in on first use
const load = () => loading ||= import('../../indicators/market-profile.js').then(m => { build = m.buildTPO; }, e => { loading = null; console.warn('[gravity] TPO', e); });

/** Rows of about `target` per day's range, in ticks. */
export const tpoRowTicks = (range, tick, target = 40) => Math.max(1, Math.round(niceSize(range / target, tick) / tick));

export function tpoProfiles(ch) {
  const bars = ch.bars, last = bars.at(-1), c = ch._tpo, o = ch.s.typeOpts;
  if (c && c.bars === bars && c.n === bars.length && c.first === bars[0] && c.h === last.h && c.l === last.l && c.o === o) return c.result;
  const symbol = ch.sym.meta.symbol || ch.s.root, tick = ch.tick;
  let rowTicks = +o?.tpoRow > 0 ? +o.tpoRow : 0;
  if (!rowTicks) {
    // one row size for all sessions, from the median session range
    const spans = build(bars, { tick, symbol, sessions: SESSIONS, rowTicks: 1e6 }).map(g => { let lo = Infinity, hi = -Infinity; for (const b of bars) if (b.t >= g.start && b.t < g.end) { lo = Math.min(lo, b.l); hi = Math.max(hi, b.h); } return hi - lo; }).sort((x, y) => x - y);
    rowTicks = tpoRowTicks(spans[spans.length >> 1] || tick, tick);
  }
  const bracket = Math.max(BRACKET, ch.s.tf / 60);
  const result = { profiles: build(bars, { tick, symbol, sessions: SESSIONS, rowTicks, bracket }), profileOptions: { bracket, display: 'Blocks + letters', showVA: true, showIB: true } };
  ch._tpo = { bars, n: bars.length, first: bars[0], h: last.h, l: last.l, o, result };
  return result;
}

export function drawTPOType(ch, ctx, p, a, b) {
  const note = ch.s.tf > 3600 ? 'TPO needs an interval of one hour or less' : !build ? 'Loading TPO…' : '';
  if (note) {
    if (!build) load().then(() => ch.invalidate());
    ctx.font = font(12); ctx.fillStyle = T.text2; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(note, ch.plotW / 2, p.top + p.h / 2); ctx.textAlign = 'left';
    return;
  }
  if (ch.bars.length) drawMarketProfiles(ch, ctx, p, tpoProfiles(ch), a, b);
}
