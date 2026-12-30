// What the loaded bars can prove about a session, week or month.
//
// A chart loads a bounded number of bars, so its first period usually starts before the first bar.
// Anything measured "since the open" or "over the previous session" is only right when that opening
// is loaded. These helpers say which periods qualify, and read 1-minute or hourly history (already
// recorded, over plain HTTP) where the chart's own bars cannot answer.
import { sessionProfileRange } from "../../data/session-profile.js";
import { isNseSymbol, symbolMeta } from "../../util.js";
import { DAY, periodId, tradingDay, tradingDayStart, weekOf } from "./session.js";

const MINUTE = 60000;
const HOUR = 3600000;
/** Longest opening window any study offers. */
export const OPENING_MINUTES = 240;
const MAX_OPENINGS = 8; // sessions of 1-minute history per chart
const HOURLY_BARS = 1200; // covers the previous month on a 23-hour market

/** Bar length in ms. Without the chart's timeframe, the shortest gap is the safe upper bound. */
export function barStep(bars, chartTf) {
  if (chartTf > 0) return chartTf * 1000;
  let step = Infinity;
  for (let i = 1; i < bars.length; i++) {
    const gap = bars[i].t - bars[i - 1].t;
    if (gap > 0 && gap < step) step = gap;
  }
  return Number.isFinite(step) ? step : MINUTE;
}

/**
 * Time from which each bar really holds data. CME bars of 2h and 4h sit on a UTC grid, so one can
 * begin during the daily or weekend break: it belongs to the session that opens inside it. If it also
 * holds trades from before the break it is `mixed`, and no session total can be split out of it.
 */
export function barOpens(bars, step, symbol = "") {
  const opens = Float64Array.from(bars, b => b.t);
  const mixed = new Uint8Array(bars.length);
  if (step <= HOUR || step >= DAY || isNseSymbol(symbol)) return { opens, mixed };
  for (let i = 0; i < bars.length; i++) {
    const t = bars[i].t, next = tradingDay(t, symbol) + 1, open = tradingDayStart(next, symbol);
    if (open >= t + step) continue;
    const monday = (next + 3) % 7 === 0;
    if (open - t <= (monday ? 49 : 1) * HOUR) opens[i] = open;
    else mixed[i] = 1;
  }
  return { opens, mixed };
}

/** Epoch ms at which the period containing t begins on the exchange calendar. */
export function periodStart(t, anchor, symbol = "") {
  if (anchor === "utcday") {
    // The day's first possible trade: NSE opens at 03:45 UTC, CME is shut on Sundays until 18:00 New York.
    const utc = Math.floor(t / DAY);
    if (isNseSymbol(symbol)) return tradingDayStart(utc, symbol);
    return (utc + 4) % 7 === 0 ? tradingDayStart(utc + 1, symbol) : utc * DAY;
  }
  const day = tradingDay(t, symbol);
  if (anchor === "week") return tradingDayStart(weekOf(day) * 7 - 3, symbol);
  if (anchor === "session") return tradingDayStart(day, symbol);
  const d = new Date(day * DAY), m = d.getUTCMonth();
  const month = anchor === "year" ? 0 : anchor === "quarter" ? m - (m % 3) : m;
  return tradingDayStart(Math.floor(Date.UTC(d.getUTCFullYear(), month, 1) / DAY), symbol);
}

/**
 * Bars grouped by session, week, month, quarter, year or UTC day ("none" = one group), each with its OHLC and:
 *  - startKnown: the period's opening is loaded (an earlier bar is loaded too, or the first bar is the
 *    opening one). Values that accumulate from the open are only right in such a period;
 *  - whole: also free of a bar shared with the next period, so its OHLC can serve as a prior level;
 *  - mixedAt: index of that shared bar, or -1.
 */
export function anchoredPeriods(bars, anchor, symbol = "", step = barStep(bars), layout = barOpens(bars, step, symbol)) {
  const { opens, mixed } = layout, periods = [];
  let cur = null;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i], id = periodId(opens[i], anchor, symbol);
    if (!cur || cur.id !== id) {
      const startKnown = anchor === "none" || (cur ? cur.mixedAt < 0 : opens[i] <= periodStart(opens[i], anchor, symbol));
      cur = { id, first: i, last: i, t: opens[i], o: b.o, h: b.h, l: b.l, c: b.c, startKnown, whole: startKnown, mixedAt: -1 };
      periods.push(cur);
    } else {
      cur.last = i;
      if (b.h > cur.h) cur.h = b.h;
      if (b.l < cur.l) cur.l = b.l;
      cur.c = b.c;
    }
    if (mixed[i] && periodId(b.t + step - 1, anchor, symbol) !== id) { cur.mixedAt = i; cur.whole = false; }
  }
  return periods;
}

/**
 * The completed period before each of `periods`, or null when it cannot be established.
 * The chart's own bars come first; hourly history covers what they do not reach.
 */
export function priorPeriods(periods, anchor, symbol, hours) {
  const history = hours?.length ? anchoredPeriods(hours, anchor, symbol, HOUR) : [];
  const at = new Map(history.map((p, k) => [p.id, k]));
  return periods.map((p, k) => {
    const own = periods[k - 1];
    if (own?.whole) return own;
    let prior = at.has(p.id) ? history[at.get(p.id) - 1] : null;
    // Just after a roll the hourly history may not hold the new period yet.
    if (!at.has(p.id) && history.length && history.at(-1).id < p.id && !(own && own.id > history.at(-1).id)) prior = history.at(-1);
    return prior?.whole ? prior : null;
  });
}

/**
 * Developing high and low of [from, to) and the opening price at `from`, for one session's bars.
 * Uses the chart's bars when they line up with the window and reach its start, else 1-minute bars.
 * Bar i only ever sees data up to its own end. Returns whether each part could be established.
 */
export function fillWindow({ bars, layout, step, period, from, to, minutes, high, low, open }) {
  const { opens } = layout, { first, last } = period;
  let exact = opens[first] <= from || (first > 0 && period.startKnown);
  if (first > 0 && opens[first - 1] < from && bars[first - 1].t + step > from) exact = false;
  for (let i = first; i <= last && exact; i++) {
    const end = bars[i].t + step;
    if ((opens[i] < from && end > from) || (opens[i] >= from && opens[i] < to && end > to)) exact = false;
  }
  const finer = minutes?.length && minutes[0].t <= from ? minutes : null;
  let openAt = -1, openPrice = NaN;
  if (open) {
    for (let i = first; i <= last && opens[i] < from + MINUTE; i++) {
      // On second bars the first trade can come a moment after the open.
      if (opens[i] === from || (step < MINUTE && i > 0 && opens[i] > from)) { openAt = i; openPrice = bars[i].o; break; }
    }
    const minute = openAt < 0 ? finer?.find(m => m.t === from) : null;
    if (minute) {
      openPrice = minute.o;
      for (let i = first; i <= last; i++) if (bars[i].t + step >= from + MINUTE) { openAt = i; break; }
    }
    if (openAt >= 0) for (let i = openAt; i <= last; i++) open[i] = openPrice;
  }
  const known = exact || !!finer;
  if (known) {
    let hi = -Infinity, lo = Infinity, m = 0;
    for (let i = first; i <= last; i++) {
      const b = bars[i], end = b.t + step;
      if (!exact) {
        for (; m < finer.length && finer[m].t + MINUTE <= end; m++) {
          if (finer[m].t < from || finer[m].t >= to) continue;
          hi = Math.max(hi, finer[m].h); lo = Math.min(lo, finer[m].l);
        }
      }
      if (opens[i] >= from && end <= to) { hi = Math.max(hi, b.h); lo = Math.min(lo, b.l); }
      if (hi >= lo) { high[i] = hi; low[i] = lo; }
    }
  }
  return { range: known, open: openAt >= 0 };
}

/**
 * `entryMinutes` hook of an indicator definition (the chart host calls it before compute). Returns
 * { minutes: Map(session start -> 1m bars), hours: 1h bars, loading } from the chart's shared request
 * cache. Bounded HTTP history only: no broker connections or subscriptions.
 */
export function sessionHistory({ minutes = false, hours = false } = {}) {
  return (sources, bars, tf, symbol, a = 0, b = bars.length - 1) => {
    if (!bars.length || !(tf < 86400)) return null;
    const out = { minutes: new Map(), hours: null, loading: false };
    const read = (key, query, ttl) => {
      const e = sources.get(key, "/api/bars?" + new URLSearchParams(query), ttl, 20000);
      if (!e.value?.bars && e.status === "loading") out.loading = true;
      return e.value?.bars || null;
    };
    if (hours) {
      const day = tradingDayStart(tradingDay(bars.at(-1).t, symbol), symbol);
      out.hours = read(`levels:${symbol}:${day}`, { symbol, tf: 3600, limit: HOURLY_BARS }, 300000);
    }
    if (minutes) {
      const meta = symbolMeta(symbol) || { root: symbol };
      const step = tf * 1000, { opens } = barOpens(bars, step, symbol);
      const end = Math.min(bars.length - 1, Math.max(0, b)), start = Math.max(0, Math.min(a, end));
      const firstLoaded = tradingDay(opens[0], symbol), days = new Set();
      for (let i = start; i <= end; i++) days.add(tradingDay(opens[i], symbol));
      days.add(tradingDay(opens[bars.length - 1], symbol));
      for (const day of [...days].sort((x, y) => x - y).slice(-MAX_OPENINGS)) {
        const from = tradingDayStart(day, symbol);
        // Bars of a minute or less are fine enough once the session's opening is loaded.
        if (tf <= 60 && !(day === firstLoaded && opens[0] > from)) continue;
        const to = sessionProfileRange(from, meta, true).start + OPENING_MINUTES * MINUTE;
        const now = sources.now?.() ?? Date.now(), done = now > to + MINUTE, key = `open:${symbol}:${from}`;
        const query = { symbol, tf: 60, from, to: Math.min(now, to) - 1, limit: 1500 };
        const rows = read(done ? key : key + ":live", query, done ? HOUR : 10000) || sources.entries?.get(key + ":live")?.value?.bars;
        if (rows) out.minutes.set(from, rows);
      }
    }
    return out;
  };
}
