import { isDhan } from './registry.js';
// America/New_York session helpers. CME Globex trading day opens 18:00 ET.
const fmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hourCycle: 'h23',
  year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
});

function parts(ts) {
  const o = {};
  for (const p of fmt.formatToParts(new Date(ts))) if (p.type !== 'literal') o[p.type] = +p.value;
  return o;
}

/** UTC offset of New York at ts, in ms (negative: -4h or -5h). */
export function etOffsetMs(ts) {
  const p = parts(ts);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(ts / 1000) * 1000) / 60000) * 60000;
}

/** Epoch ms of a New York wall-clock time. */
export function etToUtc(y, mo, d, h, mi = 0) {
  const local = Date.UTC(y, mo - 1, d, h, mi);
  let utc = local - etOffsetMs(local + 5 * 3600e3);
  utc = local - etOffsetMs(utc);
  return utc;
}

const sessCache = new Map();

/** Start (18:00 ET) of the Globex session that contains ts: the latest 18:00 ET <= ts. */
export function sessionStart(ts, symbol = '') {
  if (isDhan(symbol)) {
    const offset = 19800000, local = ts + offset;
    let open = Math.floor(local / 86400e3) * 86400e3 + (9 * 60 + 15) * 60000;
    if (local < open) open -= 86400e3;
    return open - offset;
  }
  const key = Math.floor(ts / 3600e3); // 18:00 ET is always on a UTC hour boundary
  let v = sessCache.get(key);
  if (v !== undefined) return v;
  const p = parts(ts);
  let day = Date.UTC(p.year, p.month - 1, p.day);
  if (p.hour < 18) day -= 86400e3;
  const d = new Date(day);
  v = etToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 18);
  if (sessCache.size > 20000) sessCache.clear();
  sessCache.set(key, v);
  return v;
}

/** Bucket start for a timeframe in seconds. Daily bars are anchored to the 18:00 ET session open. */
export function bucketOf(ts, tf, symbol = '') {
  if (tf >= 86400) return sessionStart(ts, symbol);
  const ms = tf * 1000;
  // Dhan: every intraday bucket starts at the NSE open. CME: buckets above 1h (2h, 4h) start at the
  // 18:00 New York session open, as TradingView draws them; 1h and below already line up on the hour.
  if ((isDhan(symbol) && tf >= 60) || tf > 3600) {
    const open = sessionStart(ts, symbol);
    return open + Math.floor((ts - open) / ms) * ms;
  }
  return Math.floor(ts / ms) * ms;
}
