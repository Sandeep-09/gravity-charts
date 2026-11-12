import { isDhanSymbol, isNseSymbol } from '../../util.js';
// CME Globex session calendar (America/New_York). A trading day opens at 18:00 ET and is named by
// the calendar date it closes on, so Sunday 18:00 ET starts Monday's trading day.
// No Intl calls: the US DST rule is computed directly (second Sunday of March 02:00 local to the
// first Sunday of November 02:00 local), which keeps per-bar lookups cheap.

const HOUR = 3600000;
export const DAY = 86400000;
const dstCache = new Map();

function nthSundayUtc(year, month, nth) {
  const first = new Date(Date.UTC(year, month, 1)).getUTCDay(); // 0 = Sunday
  const date = 1 + ((7 - first) % 7) + (nth - 1) * 7;
  return Date.UTC(year, month, date);
}

function dstRange(year) {
  let r = dstCache.get(year);
  if (!r) {
    // 02:00 EST = 07:00 UTC (start); 02:00 EDT = 06:00 UTC (end)
    r = [nthSundayUtc(year, 2, 2) + 7 * HOUR, nthSundayUtc(year, 10, 1) + 6 * HOUR];
    dstCache.set(year, r);
  }
  return r;
}

/** UTC offset of New York in ms at instant t (-4h in summer, -5h in winter). */
export function nyOffset(t) {
  const [a, b] = dstRange(new Date(t).getUTCFullYear());
  return t >= a && t < b ? -4 * HOUR : -5 * HOUR;
}

/** Trading-day number (days since 1970-01-01 of the closing calendar date). */
export function tradingDay(t, symbol = '') {
  if (isNseSymbol(symbol)) return Math.floor((t + 19800000 - (9 * 60 + 15) * 60000) / DAY);
  return Math.floor((t + nyOffset(t) + 6 * HOUR) / DAY);
}

/** Epoch ms of the 18:00 ET open of trading day `day`. */
export function tradingDayStart(day, symbol = '') {
  if (isNseSymbol(symbol)) return day * DAY + (9 * 60 + 15) * 60000 - 19800000;
  const guess = day * DAY - 6 * HOUR + 5 * HOUR;
  return day * DAY - 6 * HOUR - nyOffset(guess);
}

/** Monday-based week number of a trading day. */
export const weekOf = (day) => Math.floor((day + 3) / 7);

function ymd(day) {
  const d = new Date(day * DAY);
  return [d.getUTCFullYear(), d.getUTCMonth()];
}

/** Resolve session/week/month from one exchange trading-day lookup. */
export function periodIds(t, symbol = '') {
  const day = tradingDay(t, symbol);
  const [y, m] = ymd(day);
  return { day, week: weekOf(day), month: y * 12 + m };
}

/** Period id of bar time t: "session" (trading day), "week", "month", "quarter", "year", "utcday". */
export function periodId(t, anchor, symbol = '') {
  if (anchor === "utcday") return Math.floor(t / DAY);
  if (anchor === "none") return 0;
  const day = tradingDay(t, symbol);
  if (anchor === "week") return weekOf(day);
  if (anchor === "month" || anchor === "quarter" || anchor === "year") {
    const [y, m] = ymd(day);
    if (anchor === "month") return y * 12 + m;
    if (anchor === "quarter") return y * 4 + Math.floor(m / 3);
    return y;
  }
  return day;
}

/** Epoch ms when the period containing bar time t ends (the next period's session open). */
export function periodEnd(t, anchor, symbol = '') {
  const day = tradingDay(t, symbol);
  if (anchor === "week") return tradingDayStart((weekOf(day) + 1) * 7 - 3, symbol);
  if (anchor === "month" || anchor === "quarter" || anchor === "year") {
    const [y, m] = ymd(day);
    let ny = y;
    let nm;
    if (anchor === "month") nm = m + 1;
    else if (anchor === "quarter") nm = Math.floor(m / 3) * 3 + 3;
    else nm = 12;
    if (nm >= 12) { ny += Math.floor(nm / 12); nm %= 12; }
    return tradingDayStart(Math.floor(Date.UTC(ny, nm, 1) / DAY), symbol);
  }
  return tradingDayStart(day + 1, symbol);
}

/** Typical bar spacing in ms (median of the first gaps). */
export function barInterval(bars) {
  const gaps = [];
  for (let i = 1; i < bars.length && gaps.length < 64; i++) {
    const g = bars[i].t - bars[i - 1].t;
    if (g > 0) gaps.push(g);
  }
  if (!gaps.length) return 60000;
  gaps.sort((a, b) => a - b);
  return gaps[gaps.length >> 1];
}
