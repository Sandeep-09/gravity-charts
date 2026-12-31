// Shared helpers: time zones, sessions, bar alignment, number formatting.

// Metadata is populated by the symbol hub; the Nifty fallback preserves saved layouts/tests.
const instrumentMetadata = new Map();
const niftyMetadata = { provider: 'Dhan', tz: 'Asia/Kolkata', tick: .1, quantityUnit: 'lots', exchange: 'NSE' };
export function registerSymbolMeta(meta) { if (meta?.root) instrumentMetadata.set(meta.root, meta); if (meta?.symbol) instrumentMetadata.set(meta.symbol, meta); }
export function symbolMeta(value) {
  if (value && typeof value === 'object') return value;
  return instrumentMetadata.get(value) || (value === 'NIFTY_SPOT' ? { ...niftyMetadata, tick:.05, kind:'INDEX', volumeAvailable:false, orderFlow:'unavailable', depthLevels:0 } : null) || (value === 'NIFTY' || /^NIFTY[FGHJKMNQUVXZ]\d{1,2}$/.test(value || '') ? niftyMetadata : null);
}
export const isDhanSymbol = value => symbolMeta(value)?.provider === 'Dhan';
export const isNseSymbol = value => { const m = symbolMeta(value); return m?.tz === 'Asia/Kolkata' || m?.session?.tz === 'Asia/Kolkata' || m?.provider === 'Dhan'; };

export const DAY = 86400000;
// Intervals the server stores. A chart interval is a number of seconds, or 'tick:N' / 'range:N'.
export const TFS = [1, 5, 10, 15, 30, 60, 120, 180, 300, 600, 900, 1800, 3600, 7200, 14400, 86400];
export const PILL_TFS = [60, 300, 900, 3600];
// Calendar intervals use a nominal length, so every numeric comparison keeps its order: whole multiples of
// MONTH are calendar months, other whole multiples of WEEK are Monday-based weeks, other days are weekdays.
export const WEEK = 7 * 86400, MONTH = 30 * 86400, YEAR = 12 * MONTH;
/** Ready-made intervals the browser builds from the server's own (data/intervals/). */
export const EXTRA_TFS = [2, 45, 2700, 5400, 21600, 28800, 43200, 3 * 86400, WEEK, MONTH, 3 * MONTH, YEAR];
export const ALL_TFS = [...TFS, ...EXTRA_TFS].sort((a, b) => a - b);
export const TRADE_TFS = ['tick:1', 'tick:10', 'tick:100', 'tick:1000', 'range:10', 'range:20', 'range:40'];

/** { kind: 'tick' | 'range', size } for intervals built from trades, else null. */
export function tradeInterval(tf) {
  const m = typeof tf === 'string' && /^(tick|range):([1-9]\d{0,5})$/.exec(tf);
  return m ? { kind: m[1], size: +m[2] } : null;
}
/** Days and longer: { unit: 'day' | 'week' | 'month', n }, else null. */
export function calendarInterval(tf) {
  if (!(tf >= 86400)) return null;
  if (tf % MONTH === 0) return { unit: 'month', n: tf / MONTH };
  if (tf % WEEK === 0) return { unit: 'week', n: tf / WEEK };
  return { unit: 'day', n: Math.max(1, Math.round(tf / 86400)) };
}
const plural = (n, unit) => n + ' ' + unit + (n === 1 ? '' : 's');

export function tfLabel(tf) {
  const trades = tradeInterval(tf), cal = calendarInterval(tf);
  if (trades) return trades.size + (trades.kind === 'tick' ? 'T' : 'R');
  if (cal) return cal.unit === 'month' ? (cal.n % 12 ? cal.n + 'M' : cal.n / 12 + 'Y') : cal.n + (cal.unit === 'week' ? 'W' : 'D');
  if (tf < 60 || tf % 60) return tf + 's';
  if (tf < 3600 || tf % 3600) return tf / 60 + 'm';
  return tf / 3600 + 'h';
}
export function tfLong(tf) {
  const trades = tradeInterval(tf), cal = calendarInterval(tf);
  if (trades) return trades.kind === 'tick' ? plural(trades.size, 'trade') : plural(trades.size, 'tick') + ' range';
  if (cal) return cal.unit === 'month' && cal.n % 12 === 0 ? plural(cal.n / 12, 'year') : plural(cal.n, cal.unit);
  if (tf < 60 || tf % 60) return plural(tf, 'second');
  if (tf < 3600 || tf % 3600) return plural(tf / 60, 'minute');
  return plural(tf / 3600, 'hour');
}

// ---------- time zones (offset cached per hour; Intl is slow)
const dtf = new Map();
const offCache = new Map();
export function tzOffset(tz, ts) {
  if (!tz || tz === 'UTC') return 0;
  const hour = Math.floor(ts / 3600000);
  const key = tz + '|' + hour;
  let v = offCache.get(key);
  if (v !== undefined) return v;
  let f = dtf.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    dtf.set(tz, f);
  }
  const p = {};
  for (const x of f.formatToParts(new Date(hour * 3600000))) p[x.type] = +x.value;
  v = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - hour * 3600000;
  if (offCache.size > 20000) offCache.clear();
  offCache.set(key, v);
  return v;
}
export const LOCAL_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
export function tzLabel(tz, ts = Date.now()) {
  const off = tzOffset(tz, ts) / 60000;
  const s = off >= 0 ? '+' : '-';
  const a = Math.abs(off);
  return 'UTC' + s + Math.floor(a / 60) + (a % 60 ? ':' + String(a % 60).padStart(2, '0') : '');
}

export function sessionStart(ts, root = '') {
  if (isNseSymbol(root)) {
    const local = ts + 19800000;
    let open = Math.floor(local / DAY) * DAY + (9 * 60 + 15) * 60000;
    if (local < open) open -= DAY;
    return open - 19800000;
  }
  const off = tzOffset('America/New_York', ts);
  const local = ts + off;
  let open = Math.floor(local / DAY) * DAY + 18 * 3600000;
  if (local < open) open -= DAY;
  return open - off;
}
/** Trading day number (days since 1970-01-01) of the exchange date a session is named by. */
const sessionDay = (ts, root) => Math.floor((sessionStart(ts, root) + DAY / 2) / DAY);
/** Session open of a trading day number. 04:00 UTC is inside both the CME and the NSE
 *  session of that date, and before New York changes its clocks. */
const sessionOfDay = (day, root) => sessionStart(day * DAY + DAY / 6, root);

// Number of the group of days, weeks or months that holds ts. Groups are counted from fixed dates, so they
// never depend on what is loaded. Day groups count Monday to Friday; a weekend session joins the Friday.
function calendarGroup(ts, cal, root) {
  const day = sessionDay(ts, root), week = Math.floor((day + 3) / 7);
  if (cal.unit === 'week') return Math.floor(week / cal.n);
  if (cal.unit === 'day') return Math.floor((week * 5 + Math.min(4, day + 3 - week * 7)) / cal.n);
  const d = new Date(day * DAY);
  return Math.floor((d.getUTCFullYear() * 12 + d.getUTCMonth()) / cal.n);
}
function calendarStart(group, cal, root) {
  const at = group * cal.n;
  if (cal.unit === 'week') return sessionOfDay(at * 7 - 3, root);
  if (cal.unit === 'day') return sessionOfDay(Math.floor(at / 5) * 7 - 3 + at % 5, root);
  return sessionOfDay(Date.UTC(Math.floor(at / 12), at % 12, 1) / DAY, root);
}

// Bars start at the exchange session open. Intervals that divide the hour (CME) or the quarter hour (NSE) line
// up with it anyway and skip the lookup. CME 2h and 4h keep the UTC grid the chart has always used for them.
export function barTime(ts, tf, root = '') {
  if (typeof tf !== 'number') return ts; // tick and range bars have no time grid
  if (tf === 86400) return sessionStart(ts, root);
  const cal = calendarInterval(tf);
  if (cal) return calendarStart(calendarGroup(ts, cal, root), cal, root);
  const offset = (isNseSymbol(root) ? tf >= 60 || 900 % tf : 3600 % tf && tf !== 7200 && tf !== 14400) ? sessionStart(ts, root) : 0;
  return offset + Math.floor((ts - offset) / (tf * 1000)) * tf * 1000;
}
export function nextBarTime(t, tf, root = '') {
  if (typeof tf !== 'number') return Infinity; // ends on a trade, not on the clock
  if (tf === 86400) return sessionStart(t + DAY + 3 * 3600000, root);
  const cal = calendarInterval(tf);
  if (cal) return calendarStart(calendarGroup(t, cal, root) + 1, cal, root);
  // an interval that does not divide the day is cut short by the next session
  return 86400 % tf ? Math.min(t + tf * 1000, sessionStart(sessionStart(t, root) + DAY + 3 * 3600000, root)) : t + tf * 1000;
}

// minutes since local midnight in tz, plus y/m/d parts
export function localParts(ts, tz) {
  const d = new Date(ts + tzOffset(tz, ts));
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds(), dow: d.getUTCDay() };
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOWS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const pad2 = (n) => (n < 10 ? '0' : '') + n;
export function fmtHM(ts, tz) { const p = localParts(ts, tz); return pad2(p.h) + ':' + pad2(p.mi); }
export function fmtHMS(ts, tz) { const p = localParts(ts, tz); return pad2(p.h) + ':' + pad2(p.mi) + ':' + pad2(p.s); }
export function fmtDate(ts, tz) { const p = localParts(ts, tz); return p.d + ' ' + MONTHS[p.mo]; }
export function fmtCrosshairTime(ts, tz, tf) {
  const p = localParts(ts, tz);
  const date = DOWS[p.dow] + ', ' + p.d + ' ' + MONTHS[p.mo] + ' ' + p.y;
  if (tf >= 86400) return date;
  return date + ' ' + pad2(p.h) + ':' + pad2(p.mi) + (tf < 60 || typeof tf !== 'number' ? ':' + pad2(p.s) : '');
}
export { MONTHS };

// ---------- numbers
export function fmtPrice(v, decimals) { return v == null || !isFinite(v) ? '—' : v.toFixed(decimals); }
export function fmtPriceComma(v, decimals) {
  if (v == null || !isFinite(v)) return '—';
  return v.toLocaleString('en-US', { minimumFractionDigits: Math.min(1, decimals), maximumFractionDigits: decimals });
}
export function fmtPriceFixed(v, d) { return v == null || !isFinite(v) ? '—' : v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }); }
export function fmtVol(v) {
  if (v == null || !isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (a >= 1e4) return (v / 1e3).toFixed(1) + 'K';
  if (a >= 1e3) return (v / 1e3).toFixed(2) + 'K';
  return String(Math.round(v));
}
export function fmtSigned(v, d) { return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d); }
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export function lowerBound(arr, v, key) {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (key(arr[m]) < v) lo = m + 1; else hi = m; }
  return lo;
}

// ---------- small event emitter
export class Emitter {
  constructor() { this._h = new Map(); }
  on(ev, fn) { let s = this._h.get(ev); if (!s) this._h.set(ev, s = new Set()); s.add(fn); return () => s.delete(fn); }
  emit(ev, ...a) { const s = this._h.get(ev); if (s) for (const fn of [...s]) fn(...a); }
}

// ---------- storage (never throws)
export const store = {
  get(k, d) { try { const v = localStorage.getItem('gravity.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('gravity.' + k, JSON.stringify(v)); return true; } catch { return false; } },
};

export function el(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
}
export function escapeHTML(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
