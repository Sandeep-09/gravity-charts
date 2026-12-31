// Shared words and numbers for the paper panels. No DOM.
import { fmtDate, fmtHMS, fmtPriceFixed } from '../../util.js';

const SIGN = { USD: '$', INR: '₹' };
export function money(v, currency = 'USD', { signed = false, digits = 2 } = {}) {
  if (v == null || !Number.isFinite(+v)) return '—';
  const n = Math.abs(+v).toLocaleString(currency === 'INR' ? 'en-IN' : 'en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return (v < 0 ? '−' : signed && v > 0 ? '+' : '') + (SIGN[currency] || '') + n;
}
export const price = (v, d = 2) => (v == null ? '—' : fmtPriceFixed(+v, d));
export const percent = (v, d = 1) => (v == null || !Number.isFinite(v) ? '—' : (v < 0 ? '−' : '') + Math.abs(v).toFixed(d) + '%');
export const when = (ts, tz) => (ts ? `${fmtDate(ts, tz)} ${fmtHMS(ts, tz)}` : '—');
export const tone = v => (v > 0 ? 'up' : v < 0 ? 'down' : '');
export const typeName = { market: 'Market', limit: 'Limit', stop: 'Stop market', 'stop-limit': 'Stop limit', take: 'Take market', 'take-limit': 'Take limit', scale: 'Scale' };
export const statusName = { working: 'Working', filled: 'Filled', cancelled: 'Cancelled' };
export const sideName = s => (s === 'buy' ? 'Buy' : 'Sell');
export const unitName = (unit, n) => (n === 1 ? unit.replace(/s$/, '') : unit);
export const orderPrice = o => (o.stop && !o.triggeredAt ? o.stop : o.limit);
export function orderName(o) { return o.role === 'target' ? 'Target' : o.role === 'stop' ? 'Stop loss' : typeName[o.type]; }
export function describe(o, unit = 'contracts', d = 2) {
  const at = [o.stop ? `trigger ${price(o.stop, d)}` : '', o.limit ? `limit ${price(o.limit, d)}` : '', o.prices ? `${price(o.prices[0], d)} to ${price(o.prices.at(-1), d)} in ${o.prices.length} orders` : ''].filter(Boolean).join(', ');
  if (o.type === 'limit') return `${sideName(o.side)} ${o.qty} ${unitName(unit, o.qty)}, limit at ${price(o.limit, d)}`;
  return `${sideName(o.side)} ${o.qty} ${unitName(unit, o.qty)}, ${typeName[o.type].toLowerCase()}${at ? ', ' + at : ''}`;
}
export const tifName = { GTC: 'Until cancelled', DAY: 'Day', IOC: 'Immediate or cancel', FOK: 'Fill or kill' };
