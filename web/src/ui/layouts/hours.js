// Regular trading hours (RTH) against the full session (ETH), and the grid lines of the time axis. No DOM in here.
import { isNseSymbol, tzOffset, localParts, lowerBound } from '../../util.js';

// Minutes after midnight in New York.
export const REGULAR_HOURS = { NQ: [9 * 60 + 30, 16 * 60], GC: [8 * 60 + 20, 13 * 60 + 30] };
export const regularHours = root => REGULAR_HOURS[root] || REGULAR_HOURS.NQ;

// null: the chart can switch. Otherwise why it cannot.
export function hoursBlocked(root, tf) {
  if (isNseSymbol(root)) return 'NSE has one session a day, so every candle is regular hours';
  if (tf >= 86400) return 'Daily candles cover the full session';
  if (tf < 60) return 'Regular hours need an interval of 1 minute or longer';
  return null;
}
// A candle counts when any part of it falls inside regular hours: a 1-hour NQ chart keeps the 9:00 candle.
export function inRegularHours(t, tfms, root) {
  const [open, close] = regularHours(root), minute = ((t + tzOffset('America/New_York', t)) % 86400000) / 60000;
  return minute < close && minute + tfms / 60000 > open;
}
export const regularBars = (bars, tfms, root) => bars.filter(b => inRegularHours(b.t, tfms, root));

// True when no shown candle covers t. Overnight trades then have no place on an RTH chart.
export function inGap(bars, t, tfms) {
  const j = lowerBound(bars, t + 1, b => b.t) - 1;
  return j < 0 || t >= bars[j].t + tfms;
}
// First bar index of each step of the time axis, for vertical grid lines. step 0 = months (see Chart.timeStep).
export function verticalMarks(times, step, tz) {
  const key = t => { if (!step) { const p = localParts(t, tz); return p.y * 12 + p.mo; } return Math.floor((step >= 864e5 ? t + tzOffset(tz, t) : t) / step); };
  const out = [];
  for (let i = 1; i < times.length; i++) if (key(times[i]) !== key(times[i - 1])) out.push(i);
  return out;
}
