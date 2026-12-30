// On which chart intervals an indicator appears.
//
// The user's choice is `tfs`, a list of intervals in seconds; absent or empty means all of them (the same rule
// as drawings). What an indicator can work with is declared by its definition: `intervals: { min, max }` in
// seconds, both optional and inclusive.
import { tfLong } from '../util.js';

export function normalizeTfs(value) {
  if (!Array.isArray(value)) return null;
  const list = [...new Set(value.filter(t => Number.isFinite(t) && t > 0))].sort((a, b) => a - b);
  return list.length ? list : null;
}
export const shownOn = (tfs, tf) => !Array.isArray(tfs) || !tfs.length || tfs.includes(tf);

// Session studies are built from 1-minute history, so they need a minute-based intraday chart.
const SESSION_INTERVALS = { min: 60, max: 14400 };
export const intervalsOf = def => def.intervals || (def.needs?.includes('sessionBars') ? SESSION_INTERVALS : null);
export function supportsInterval(def, tf) {
  const r = intervalsOf(def);
  return !r || ((r.min == null || tf >= r.min) && (r.max == null || tf <= r.max));
}
export function intervalsText(def) {
  const r = intervalsOf(def);
  if (!r) return '';
  if (r.min != null && r.max != null) return `Works on ${tfLong(r.min)} to ${tfLong(r.max)}.`;
  return r.min != null ? `Works on ${tfLong(r.min)} and longer.` : `Works on ${tfLong(r.max)} and shorter.`;
}
