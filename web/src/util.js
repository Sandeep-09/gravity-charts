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
export const TFS = [1, 5, 10, 15, 30, 60, 120, 180, 300, 600, 900, 1800, 3600, 7200, 14400, 86400];
export const PILL_TFS = [60, 300, 900, 3600];

export function tfLabel(tf) {
  if (tf < 60) return tf + 's';
  if (tf < 3600) return tf / 60 + 'm';
  if (tf < 86400) return tf / 3600 + 'h';
  return '1D';
}
export function tfLong(tf) {
  if (tf < 60) return tf + (tf === 1 ? ' second' : ' seconds');
  if (tf < 3600) return tf / 60 + (tf === 60 ? ' minute' : ' minutes');
  if (tf < 86400) return tf / 3600 + (tf === 3600 ? ' hour' : ' hours');
  return '1 day';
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
export function barTime(ts, tf, root = '') {
  if (tf >= 86400) return sessionStart(ts, root);
  const offset = isNseSymbol(root) && tf >= 60 ? sessionStart(ts, root) : 0;
  return offset + Math.floor((ts - offset) / (tf * 1000)) * tf * 1000;
}
export function nextBarTime(t, tf, root = '') {
  return tf >= 86400 ? sessionStart(t + DAY + 3 * 3600000, root) : t + tf * 1000;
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
  return date + ' ' + pad2(p.h) + ':' + pad2(p.mi) + (tf < 60 ? ':' + pad2(p.s) : '');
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
