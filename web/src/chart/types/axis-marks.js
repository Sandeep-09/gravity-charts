// Labels and lines on the price axis: last price, previous close, high and low, bid and ask, countdown.
import { sessionStart } from '../../util.js';

export const MARK_MODES = [['off', 'Off'], ['label', 'Label'], ['line', 'Line'], ['both', 'Label and line']];
export const MARKS = [['last', 'Last price'], ['prevClose', 'Previous close'], ['highLow', 'High and low in view'], ['bidAsk', 'Bid and ask'], ['countdown', 'Candle countdown']];
const DEFAULTS = { last: 'both', prevClose: 'off', highLow: 'off', bidAsk: 'off', countdown: 'label' };

/** The saved mode of a mark. The older countdown switch still turns the countdown off. */
export function markMode(s, id) {
  if (id === 'countdown' && s.countdown === false) return 'off';
  const m = s.axisMarks?.[id];
  return MARK_MODES.some(x => x[0] === m) && !(id === 'countdown' && m === 'off') ? m : DEFAULTS[id];
}
export function setMarkMode(s, id, mode) {
  if (id === 'countdown') s.countdown = mode !== 'off';
  if (id !== 'countdown' || mode !== 'off') s.axisMarks = { ...s.axisMarks, [id]: mode };
}
export const hasLabel = mode => mode === 'label' || mode === 'both';
export const hasLine = mode => mode === 'line' || mode === 'both';

/** Close of the session before the last bar's; null until that session is loaded. */
export function previousClose(bars, root, tf) {
  const n = bars.length;
  if (n < 2) return null;
  if (tf >= 86400) return bars[n - 2].c;
  const start = sessionStart(bars[n - 1].t, root);
  let lo = 0, hi = n;
  while (lo < hi) { const m = (lo + hi) >> 1; if (bars[m].t < start) lo = m + 1; else hi = m; }
  return lo ? bars[lo - 1].c : null;
}
export function highLow(bars, a, b) {
  let hi = -Infinity, lo = Infinity;
  for (let i = Math.max(0, a); i <= Math.min(b, bars.length - 1); i++) { if (bars[i].h > hi) hi = bars[i].h; if (bars[i].l < lo) lo = bars[i].l; }
  return hi >= lo ? { hi, lo } : null;
}
export function bestQuote(book) {
  const price = r => { const v = Array.isArray(r) ? r[0] : r?.price; return Number.isFinite(v) && v > 0 ? v : null; };
  const pick = (rows, f) => { const v = (rows || []).map(price).filter(x => x != null); return v.length ? f(...v) : null; };
  return { bid: pick(book?.bids?.slice(0, 5), Math.max), ask: pick(book?.asks?.slice(0, 5), Math.min) };
}

/** Everything except the last price: [{ id, tag, price, line, label }]. */
export function axisLevels({ s, bars, a, b, root, tf, prevClose, book }) {
  const out = [], add = (id, tag, price, mode) => { if (Number.isFinite(price)) out.push({ id, tag, price, line: hasLine(mode), label: hasLabel(mode) }); };
  const pc = markMode(s, 'prevClose'), hl = markMode(s, 'highLow'), ba = markMode(s, 'bidAsk');
  if (pc !== 'off') add('prevClose', 'PC', Number.isFinite(prevClose) ? prevClose : previousClose(bars, root, tf), pc);
  if (hl !== 'off') { const r = highLow(bars, a, b); if (r) { add('high', 'H', r.hi, hl); add('low', 'L', r.lo, hl); } }
  if (ba !== 'off') { const q = bestQuote(book); add('ask', 'A', q.ask, ba); add('bid', 'B', q.bid, ba); }
  return out;
}

/**
 * Move labels of height h apart, each to the nearest free place, keeping clear of `taken` [[top, bottom]].
 * Returns one centre per input, or null where the axis has no room left.
 */
export function spreadLabels(ys, h, top, bottom, taken = []) {
  const busy = taken.map(r => [...r]), out = new Array(ys.length).fill(null);
  const free = y => y - h / 2 >= top && y + h / 2 <= bottom && busy.every(([t, b]) => y + h / 2 <= t || y - h / 2 >= b);
  ys.forEach((y0, k) => {
    const y = Math.max(top + h / 2, Math.min(bottom - h / 2, y0));
    const spots = [y, ...busy.flatMap(([t, b]) => [t - h / 2, b + h / 2])].filter(free);
    if (!spots.length) return;
    out[k] = spots.reduce((p, q) => Math.abs(q - y) < Math.abs(p - y) ? q : p);
    busy.push([out[k] - h / 2, out[k] + h / 2]);
  });
  return out;
}
