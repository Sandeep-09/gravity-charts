// Period support and return calculations for market heatmap, overview, screener and symbol page.
// Offers only periods that the supplied feed or bar history can actually prove.
// Blank (null) rather than wrong when history starts mid-period (AGENTS.md rules 6 & 7).
import { DAY, tradingDay, tradingDayStart } from '../../indicators/lib/session.js';

const HOUR = 3600000;

export const PERIODS = Object.freeze([
  { id: 'session', label: '1D', longLabel: 'Session (1D)', lookbackMs: 0 },
  { id: '1H', label: '1H', longLabel: '1 Hour', lookbackMs: HOUR },
  { id: '1W', label: '1W', longLabel: '1 Week', lookbackMs: 7 * DAY },
  { id: '1M', label: '1M', longLabel: '1 Month', lookbackMs: 30 * DAY },
  { id: '3M', label: '3M', longLabel: '3 Months', lookbackMs: 90 * DAY },
  { id: 'YTD', label: 'YTD', longLabel: 'Year to date', lookbackMs: null },
  { id: '1Y', label: '1Y', longLabel: '1 Year', lookbackMs: 365 * DAY },
]);

export const PERIOD_MAP = Object.freeze(Object.fromEntries(PERIODS.map(p => [p.id, p])));

const finite = v => (typeof v === 'number' && Number.isFinite(v)) ? v : null;

/**
 * Last bar in ascending `bars` with `b.t <= targetTs`, or null if `bars[0].t > targetTs`.
 */
export function lastBarAtOrBefore(bars, targetTs) {
  if (!Array.isArray(bars) || !bars.length || bars[0].t > targetTs) return null;
  let lo = 0, hi = bars.length - 1, ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].t <= targetTs) { ans = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  return bars[ans];
}

function validBars(bars) {
  if (!Array.isArray(bars) || bars.length < 2) return null;
  // Require finite timestamps and closes.
  const first = bars[0], last = bars[bars.length - 1];
  if (!Number.isFinite(first?.t) || !Number.isFinite(last?.t) || last.t <= first.t) return null;
  return bars;
}

function minBarGap(bars) {
  let step = Infinity;
  const n = Math.min(bars.length, 64);
  for (let i = 1; i < n; i++) {
    const g = bars[i].t - bars[i - 1].t;
    if (g > 0 && g < step) step = g;
  }
  return step;
}

/**
 * Compute percentage return for a single symbol over `periodId`.
 * Returns `{ value: number | null, base: number | null, latest: number | null, estimate: boolean, source: string | null, reason: string | null }`.
 */
export function computePeriodReturn(item, periodId = 'session', bars = null) {
  const period = PERIOD_MAP[periodId];
  if (!period) return { value: null, base: null, latest: null, estimate: false, source: null, reason: 'Unknown period.' };

  // 1. Session (1D): prefer the live feed's session change; fall back to bars only when a prior session close or full session open is covered.
  if (periodId === 'session') {
    if (finite(item?.chgPct) != null) {
      return {
        value: item.chgPct,
        base: finite(item.prevClose),
        latest: finite(item.last),
        estimate: Boolean(item.changeIsEstimate),
        source: 'feed',
        reason: null,
      };
    }
    const last = finite(item?.last), prev = finite(item?.prevClose);
    if (last != null && prev != null && prev > 0) {
      return {
        value: ((last - prev) / prev) * 100,
        base: prev,
        latest: last,
        estimate: Boolean(item.changeIsEstimate),
        source: 'feed',
        reason: null,
      };
    }
    const list = validBars(bars);
    if (!list) return { value: null, base: null, latest: last, estimate: false, source: null, reason: 'No session change or bar history available.' };
    const symKey = item?.rawMeta || item?.root || item?.id || '';
    const lastBar = list[list.length - 1];
    const latest = finite(item?.last) ?? finite(lastBar.c);
    if (latest == null) return { value: null, base: null, latest: null, estimate: false, source: null, reason: 'Latest price unavailable.' };
    const curDay = tradingDay(lastBar.t, symKey);
    const curStart = tradingDayStart(curDay, symKey);
    // Prefer the close of the previous trading day if loaded.
    const prior = lastBarAtOrBefore(list, curStart - 1);
    if (prior && finite(prior.c) != null && prior.c > 0) {
      return { value: ((latest - prior.c) / prior.c) * 100, base: prior.c, latest, estimate: false, source: 'bars-prior-close', reason: null };
    }
    // Otherwise use session open ONLY if history reaches the actual session open (never mid-session).
    if (list[0].t <= curStart && finite(list[0].o) != null && list[0].o > 0) {
      return { value: ((latest - list[0].o) / list[0].o) * 100, base: list[0].o, latest, estimate: true, source: 'bars-session-open', reason: null };
    }
    return { value: null, base: null, latest, estimate: false, source: null, reason: 'Bar history starts mid-session without previous close.' };
  }

  // 2. Explicit pre-computed period returns supplied by the data source (never invented).
  if (item?.returns && finite(item.returns[periodId]) != null) {
    return {
      value: item.returns[periodId],
      base: null,
      latest: finite(item.last),
      estimate: false,
      source: 'returns',
      reason: null,
    };
  }

  // 3. Bar-history derived periods (1H, 1W, 1M, 3M, YTD, 1Y).
  const list = validBars(bars);
  if (!list) {
    return {
      value: null,
      base: null,
      latest: finite(item?.last),
      estimate: false,
      source: null,
      reason: 'Feed carries session change only; bar history is not loaded.',
    };
  }

  const symKey = item?.rawMeta || item?.root || item?.id || '';
  const lastBar = list[list.length - 1];
  const latest = finite(item?.last) ?? finite(lastBar.c);
  if (latest == null) return { value: null, base: null, latest: null, estimate: false, source: null, reason: 'Latest price unavailable.' };

  if (periodId === 'YTD') {
    const curDay = tradingDay(lastBar.t, symKey);
    const year = new Date(curDay * DAY).getUTCFullYear();
    const jan1Day = Math.floor(Date.UTC(year, 0, 1) / DAY);
    const yearStartTs = tradingDayStart(jan1Day, symKey);
    // Exact YTD needs the last close of the prior year, or a bar anchored at the start of the year.
    const priorYearBar = lastBarAtOrBefore(list, yearStartTs - 1);
    if (priorYearBar && finite(priorYearBar.c) != null && priorYearBar.c > 0) {
      return { value: ((latest - priorYearBar.c) / priorYearBar.c) * 100, base: priorYearBar.c, latest, estimate: false, source: 'bars', reason: null };
    }
    if (list[0].t <= yearStartTs && finite(list[0].o) != null && list[0].o > 0) {
      return { value: ((latest - list[0].o) / list[0].o) * 100, base: list[0].o, latest, estimate: false, source: 'bars', reason: null };
    }
    return {
      value: null,
      base: null,
      latest,
      estimate: false,
      source: null,
      reason: `Loaded history starts after ${year}-01-01; prior year close is not available.`,
    };
  }

  if (periodId === '1H' && minBarGap(list) > HOUR) {
    return {
      value: null,
      base: null,
      latest,
      estimate: false,
      source: null,
      reason: 'Requires hourly or finer bars; loaded history uses a coarser interval.',
    };
  }

  const targetTs = lastBar.t - period.lookbackMs;
  const baseBar = lastBarAtOrBefore(list, targetTs);
  if (!baseBar || finite(baseBar.c) == null || baseBar.c <= 0) {
    const spanDays = Math.max(0, (lastBar.t - list[0].t) / DAY);
    const needDays = period.lookbackMs / DAY;
    const spanText = spanDays < 1 ? `${Math.round(spanDays * 24)}h` : `${Math.floor(spanDays)}d`;
    const needText = needDays < 1 ? `${Math.round(needDays * 24)}h` : `${Math.round(needDays)}d`;
    return {
      value: null,
      base: null,
      latest,
      estimate: false,
      source: null,
      reason: `Loaded history spans ${spanText}; at least ${needText} required for ${period.label}.`,
    };
  }

  return {
    value: ((latest - baseBar.c) / baseBar.c) * 100,
    base: baseBar.c,
    latest,
    estimate: false,
    source: 'bars',
    reason: null,
  };
}

/**
 * Evaluate which periods are supported across a symbol list and provide a crisp one-line reason
 * for every disabled period.
 */
export function evaluatePeriodSupport(items, barsById = null) {
  const total = Array.isArray(items) ? items.length : 0;
  let maxSpanMs = 0;
  let anyBars = false;
  for (const item of items || []) {
    const bars = barsById?.get ? barsById.get(item.id) : barsById?.[item.id];
    const list = validBars(bars);
    if (list) {
      anyBars = true;
      const span = list[list.length - 1].t - list[0].t;
      if (span > maxSpanMs) maxSpanMs = span;
    }
  }

  return PERIODS.map(period => {
    let covered = 0;
    let sampleReason = null;
    for (const item of items || []) {
      const bars = barsById?.get ? barsById.get(item.id) : barsById?.[item.id];
      const res = computePeriodReturn(item, period.id, bars);
      if (res.value != null) covered++;
      else if (!sampleReason && res.reason) sampleReason = res.reason;
    }
    const supported = covered > 0;
    let reason = null;
    if (!supported) {
      if (!total) reason = 'No symbols loaded yet.';
      else if (period.id === 'session') reason = 'No session change or previous close received yet.';
      else if (!anyBars) reason = `Requires bar history (${period.longLabel}); watchlist feed carries session change only.`;
      else if (period.id === 'YTD') reason = sampleReason || 'Loaded history does not reach the start of the calendar year.';
      else if (period.id === '1H' && sampleReason && sampleReason.includes('coarser interval')) reason = sampleReason;
      else {
        const spanDays = maxSpanMs / DAY;
        const spanText = spanDays < 1 ? `${Math.max(1, Math.round(spanDays * 24))}h` : `${Math.floor(spanDays)} day${Math.floor(spanDays) === 1 ? '' : 's'}`;
        const needDays = period.lookbackMs / DAY;
        const needText = needDays < 1 ? `${Math.round(needDays * 24)}h` : `${Math.round(needDays)} days`;
        reason = `Loaded history spans ${spanText}; at least ${needText} required for ${period.label}.`;
      }
    }
    return {
      ...period,
      supported,
      covered,
      total,
      reason,
    };
  });
}

/**
 * Compute current-session OHLC from bars ONLY if the session's opening is covered (no mid-session fakes).
 */
export function sessionOHLCFromBars(bars, symbol = '') {
  const list = validBars(bars) || (Array.isArray(bars) && bars.length === 1 && Number.isFinite(bars[0]?.t) ? bars : null);
  if (!list) return { covered: false, open: null, high: null, low: null, close: null, volume: null, reason: 'No bar history loaded.' };
  const last = list[list.length - 1];
  const curDay = tradingDay(last.t, symbol);
  const startTs = tradingDayStart(curDay, symbol);
  const hasPrior = list[0].t < startTs;
  const startsAtOpen = list[0].t === startTs;
  if (!hasPrior && !startsAtOpen) {
    return { covered: false, open: null, high: null, low: null, close: null, volume: null, reason: 'Loaded bars begin mid-session; full session range unavailable.' };
  }
  let open = null, high = -Infinity, low = Infinity, close = null, volume = 0, hasVol = false;
  for (const b of list) {
    if (tradingDay(b.t, symbol) !== curDay) continue;
    if (open == null) open = finite(b.o);
    if (finite(b.h) != null && b.h > high) high = b.h;
    if (finite(b.l) != null && b.l < low) low = b.l;
    if (finite(b.c) != null) close = b.c;
    if (finite(b.v) != null) { volume += b.v; hasVol = true; }
  }
  if (open == null || !Number.isFinite(high) || !Number.isFinite(low)) {
    return { covered: false, open: null, high: null, low: null, close: null, volume: null, reason: 'Current session has no valid bars.' };
  }
  return { covered: true, open, high, low, close, volume: hasVol ? volume : null, reason: null };
}
