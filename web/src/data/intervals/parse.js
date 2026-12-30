// Typed intervals: "45", "45s", "90m", "6h", "3D", "2W", "M", "1Y", "100T", "10R".
import { ALL_TFS, MONTH, TFS, WEEK, YEAR, isNseSymbol, tradeInterval } from '../../util.js';

const WORDS = {
  s: 's', sec: 's', secs: 's', second: 's', seconds: 's', min: 'm', mins: 'm', minute: 'm', minutes: 'm',
  h: 'h', hr: 'h', hrs: 'h', hour: 'h', hours: 'h', d: 'D', day: 'D', days: 'D', w: 'W', wk: 'W', week: 'W', weeks: 'W',
  mo: 'M', month: 'M', months: 'M', y: 'Y', yr: 'Y', year: 'Y', years: 'Y',
  t: 'T', tick: 'T', ticks: 'T', trade: 'T', trades: 'T', r: 'R', range: 'R',
};
const SECONDS = { s: 1, m: 60, h: 3600, D: 86400, W: WEEK, M: MONTH, Y: YEAR };
const fail = (error) => ({ tf: null, error });

/** { tf, error }. A number alone means minutes; only "m" (minutes) and "M" (months) depend on case. */
export function parseInterval(text) {
  const m = /^(\d{0,7})\s*([a-z]*)$/i.exec(String(text ?? '').trim());
  if (!m || (!m[1] && !m[2])) return fail('Type a number and a unit, such as 45s, 90m, 6h, 3D, 2W, 1M, 100T or 10R');
  const unit = m[2] === 'm' || !m[2] ? 'm' : m[2] === 'M' ? 'M' : WORDS[m[2].toLowerCase()];
  if (!unit) return fail(`Unknown unit "${m[2]}"`);
  const n = m[1] ? +m[1] : 1;
  if (!n) return fail('The interval must be at least 1');
  if (unit === 'T' || unit === 'R') {
    const tf = (unit === 'T' ? 'tick:' : 'range:') + n;
    return tradeInterval(tf) ? { tf, error: null } : fail('Use at most 999999');
  }
  const tf = n * SECONDS[unit];
  if ('smh'.includes(unit)) return tf > 86400 ? fail('Use days for intervals longer than 24 hours') : { tf, error: null };
  if (tf > 10 * YEAR) return fail('Use at most 10 years');
  // 30 days and 30 weeks have the nominal length of whole months
  if ('DW'.includes(unit) && tf % MONTH === 0) return fail(`Use months instead, such as ${tf / MONTH}M`);
  return { tf, error: null };
}

/** True for any interval a chart can show. */
export const isInterval = (tf) => ALL_TFS.includes(tf) || !!tradeInterval(tf)
  || (Number.isInteger(tf) && tf > 0 && tf <= 10 * YEAR && (tf < 86400 || tf % 86400 === 0));

/**
 * The interval to request for `tf`: itself when the server has it, else the longest stored one that divides it.
 * CME 2h and 4h bars may sit on a UTC grid and straddle the session open, so nothing is built from them.
 */
export function baseInterval(tf, root = '', stored = TFS) {
  if (stored.includes(tf)) return tf;
  if (tf > 86400) return 86400;
  let best = null;
  const longest = isNseSymbol(root) ? Infinity : 3600;
  for (const s of stored) if (s < tf && s <= longest && tf % s === 0 && (best == null || s > best)) best = s;
  return best;
}
