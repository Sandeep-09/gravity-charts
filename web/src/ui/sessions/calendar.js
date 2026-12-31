// Pure session calendar engine for New York, London, Tokyo, CME Globex and NSE.
// Computes open/closed/break/holiday state and exact UTC countdowns across DST changes,
// weekends, holidays (web/src/data/holidays.js) and NSE dated closes (web/src/data/nse-hours.js).
import { DAY, localParts, pad2, tzLabel, tzOffset } from '../../util.js';
import { exchangeDate, isWeekendDate, longDate, relativeDay, upcomingRows, yearLoaded } from '../../data/holidays.js';
import { hhmm, isNseFutures, nseClose } from '../../data/nse-hours.js';
import { tradingDayStart } from '../../indicators/lib/session.js';

const MINUTE = 60000;
const HOUR = 3600000;
const IST_OFFSET = 19800000;
const LOOKAHEAD_DAYS = 21;

export const SESSION_IDS = Object.freeze(['ny', 'london', 'tokyo', 'cme', 'nse']);

export const SESSIONS = Object.freeze({
  ny: Object.freeze({
    id: 'ny',
    name: 'New York',
    short: 'NY',
    venue: 'NYSE / Nasdaq',
    tz: 'America/New_York',
    kind: 'intraday',
    intervals: Object.freeze([Object.freeze({ start: 9 * 60 + 30, end: 16 * 60, label: 'Regular' })]),
    holidayKeys: Object.freeze(['NYSE', 'NY', 'US', 'NASDAQ', 'ny']),
  }),
  london: Object.freeze({
    id: 'london',
    name: 'London',
    short: 'LON',
    venue: 'LSE',
    tz: 'Europe/London',
    kind: 'intraday',
    intervals: Object.freeze([Object.freeze({ start: 8 * 60, end: 16 * 60 + 30, label: 'Regular' })]),
    holidayKeys: Object.freeze(['LSE', 'LONDON', 'UK', 'london']),
  }),
  tokyo: Object.freeze({
    id: 'tokyo',
    name: 'Tokyo',
    short: 'TYO',
    venue: 'TSE',
    tz: 'Asia/Tokyo',
    kind: 'intraday',
    intervals: Object.freeze([
      Object.freeze({ start: 9 * 60, end: 11 * 60 + 30, label: 'Morning', breakAfter: true }),
      Object.freeze({ start: 12 * 60 + 30, end: 15 * 60 + 30, label: 'Afternoon' }),
    ]),
    holidayKeys: Object.freeze(['TSE', 'JPX', 'TOKYO', 'JP', 'tokyo']),
  }),
  cme: Object.freeze({
    id: 'cme',
    name: 'CME',
    short: 'CME',
    venue: 'CME Globex',
    tz: 'America/New_York',
    kind: 'globex',
    openMinute: 18 * 60,
    closeMinute: 17 * 60,
    holidayKeys: Object.freeze(['CME', 'CME_GLOBEX', 'cme']),
  }),
  nse: Object.freeze({
    id: 'nse',
    name: 'NSE',
    short: 'NSE',
    venue: 'NSE',
    tz: 'Asia/Kolkata',
    kind: 'nse',
    openMinute: 9 * 60 + 15,
    holidayKeys: Object.freeze(['NSE', 'nse']),
  }),
});

export function utcDayNumber(dateStr) {
  const [y, mo, d] = dateStr.split('-').map(Number);
  return Math.floor(Date.UTC(y, mo - 1, d) / DAY);
}

export function addDays(dateStr, delta) {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d + delta));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function parseClock(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(String(value || ''));
  if (!m) return null;
  const h = +m[1], mi = +m[2];
  if (h < 0 || h > 24 || mi < 0 || mi > 59 || (h === 24 && mi > 0)) return null;
  return h * 60 + mi;
}

/**
 * Convert a local wall-clock (YYYY-MM-DD, minuteOfDay) in IANA zone `tz` to exact UTC epoch ms.
 * Handles spring-forward gaps and fall-back repeated hours cleanly.
 */
export function localToUtc(tz, dateStr, minuteOfDay) {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const wall = Date.UTC(y, mo - 1, d, 0, minuteOfDay, 0);
  if (!tz || tz === 'UTC') return wall;
  if (tz === 'Asia/Kolkata') return wall - IST_OFFSET;
  if (tz === 'Asia/Tokyo') return wall - 9 * HOUR;

  let utc = wall - tzOffset(tz, wall);
  const off2 = tzOffset(tz, utc);
  utc = wall - off2;
  const off3 = tzOffset(tz, utc);
  if (off3 !== off2) {
    const candA = wall - off2;
    const candB = wall - off3;
    const backA = candA + tzOffset(tz, candA);
    const backB = candB + tzOffset(tz, candB);
    if (backA === wall && backB === wall) return Math.min(candA, candB);
    if (backA === wall) return candA;
    if (backB === wall) return candB;
    return Math.max(candA, candB);
  }
  return utc;
}

export function isDstAt(tz, ts) {
  if (!tz || tz === 'UTC' || tz === 'Asia/Tokyo' || tz === 'Asia/Kolkata') return false;
  const year = new Date(ts).getUTCFullYear();
  const jan = tzOffset(tz, Date.UTC(year, 0, 1, 12));
  const jul = tzOffset(tz, Date.UTC(year, 6, 1, 12));
  if (jan === jul) return false;
  return tzOffset(tz, ts) > Math.min(jan, jul);
}

export function tzShortName(tz, ts) {
  const dst = isDstAt(tz, ts);
  if (tz === 'America/New_York') return dst ? 'EDT' : 'EST';
  if (tz === 'Europe/London') return dst ? 'BST' : 'GMT';
  if (tz === 'America/Chicago') return dst ? 'CDT' : 'CST';
  if (tz === 'Asia/Tokyo') return 'JST';
  if (tz === 'Asia/Kolkata') return 'IST';
  if (tz === 'UTC') return 'UTC';
  return tzLabel(tz, ts);
}

export function resolveExchangeCalendar(holidays, def) {
  if (!holidays || typeof holidays !== 'object') return null;
  const map = holidays.exchanges && typeof holidays.exchanges === 'object' ? holidays.exchanges : holidays;
  for (const key of def.holidayKeys) {
    if (map[key] && typeof map[key] === 'object') return map[key];
  }
  return null;
}

export function findHolidayDay(exchange, dateStr, product = null) {
  if (!exchange?.years) return null;
  const year = dateStr.slice(0, 4);
  if (!yearLoaded(exchange, year)) return null;
  const days = exchange.years[year]?.days || [];
  let fallback = null;
  for (const day of days) {
    if (day.date !== dateStr) continue;
    if (!day.products || !day.products.length) {
      fallback = day;
      if (!product) return day;
    } else if (product && day.products.includes(product)) {
      return day;
    } else if (!product) {
      fallback = fallback || day;
    }
  }
  return fallback;
}

function nseOptions(opts) {
  if (typeof opts?.nseFutures === 'boolean') return opts.nseFutures;
  if (opts?.symbolMeta) return isNseFutures(opts.symbolMeta);
  return false;
}

function cmeProductOf(opts) {
  if (opts?.cmeProduct === 'metals' || opts?.cmeProduct === 'equity') return opts.cmeProduct;
  const root = opts?.symbolMeta?.root;
  if (root === 'GC' || root === 'MGC') return 'metals';
  return 'equity';
}

function cmeCurrentTradeDate(now) {
  const p = localParts(now, 'America/New_York');
  const dateStr = `${p.y}-${pad2(p.mo + 1)}-${pad2(p.d)}`;
  return p.h >= 18 ? addDays(dateStr, 1) : dateStr;
}

function holidayMeta(day) {
  return day ? { date: day.date, name: day.name || 'Market holiday', type: day.type, note: day.note || '' } : null;
}

/**
 * Compute exact UTC trading intervals [start, end) for one session trade date `dateStr`.
 */
export function intervalsForDate(id, dateStr, opts = {}) {
  const def = SESSIONS[id];
  if (!def) throw new Error(`Unknown session: ${id}`);
  const exchange = resolveExchangeCalendar(opts.holidays, def);
  const holTz = exchange?.timezone || def.tz;
  const weekend = isWeekendDate(dateStr);

  if (def.kind === 'nse') {
    const fo = nseOptions(opts);
    const live = opts.marketStatus?.dhan?.market;
    const liveCurrent = live && live.date === dateStr;
    if (liveCurrent) {
      if (live.holiday === true) {
        return { intervals: [], holiday: { date: dateStr, name: live.name || 'Market holiday', type: 'closed', note: '' } };
      }
      const today = (fo && live.fo) || live;
      if (today?.kind === 'special') {
        const openMin = parseClock(today.openMinute ?? today.open);
        const closeMin = parseClock(today.closeMinute ?? today.close);
        if (openMin != null && closeMin != null && closeMin > openMin) {
          return {
            intervals: [{
              start: localToUtc('Asia/Kolkata', dateStr, openMin),
              end: localToUtc('Asia/Kolkata', dateStr, closeMin),
              label: 'Special session',
              special: true,
            }],
            holiday: { date: dateStr, name: today.name || live.name || 'Special session', type: 'special', note: '' },
          };
        }
        return { intervals: [], holiday: { date: dateStr, name: today.name || 'Special session', type: 'special', note: '' } };
      }
      if (!weekend && today?.openMinute != null && today?.closeMinute != null) {
        return {
          intervals: [{
            start: localToUtc('Asia/Kolkata', dateStr, today.openMinute),
            end: localToUtc('Asia/Kolkata', dateStr, today.closeMinute),
            label: fo ? 'F&O' : 'Regular',
          }],
          holiday: null,
        };
      }
    }

    const day = findHolidayDay(exchange, dateStr);
    if (day) {
      if (day.type === 'closed') return { intervals: [], holiday: holidayMeta(day) };
      if (day.type === 'special') {
        const openMin = parseClock(day.open);
        const closeMin = parseClock(day.close);
        if (openMin != null && closeMin != null && closeMin > openMin) {
          return {
            intervals: [{
              start: localToUtc(holTz, dateStr, openMin),
              end: localToUtc(holTz, dateStr, closeMin),
              label: 'Special session',
              special: true,
            }],
            holiday: holidayMeta(day),
          };
        }
        return { intervals: [], holiday: holidayMeta(day) };
      }
      if (day.type === 'early-close' && !weekend) {
        const openUtc = tradingDayStart(utcDayNumber(dateStr), 'NIFTY');
        const closeMin = parseClock(day.close);
        const closeUtc = closeMin != null ? localToUtc(holTz, dateStr, closeMin) : localToUtc('Asia/Kolkata', dateStr, nseClose(dateStr, fo));
        return {
          intervals: closeUtc > openUtc ? [{ start: openUtc, end: closeUtc, label: 'Early close', earlyClose: true }] : [],
          holiday: holidayMeta(day),
        };
      }
    }

    if (weekend) return { intervals: [], holiday: null };
    const openUtc = tradingDayStart(utcDayNumber(dateStr), 'NIFTY');
    const closeUtc = localToUtc('Asia/Kolkata', dateStr, nseClose(dateStr, fo));
    return {
      intervals: [{ start: openUtc, end: closeUtc, label: fo ? 'F&O' : 'Regular' }],
      holiday: null,
    };
  }

  if (def.kind === 'globex') {
    const product = cmeProductOf(opts);
    const liveCme = opts.marketStatus?.cmeMarket?.[product];
    if (liveCme?.holiday === true) {
      const targetDate = liveCme.date || opts._cmeTradeDate;
      if (targetDate && dateStr === targetDate) {
        return { intervals: [], holiday: { date: dateStr, name: liveCme.name || 'Market holiday', type: 'closed', note: '' } };
      }
    }

    const day = findHolidayDay(exchange, dateStr, product);
    if (day?.type === 'closed') return { intervals: [], holiday: holidayMeta(day) };
    if (day?.type === 'special') {
      const openMin = parseClock(day.open);
      const closeMin = parseClock(day.close);
      if (openMin != null && closeMin != null && closeMin > openMin) {
        return {
          intervals: [{
            start: localToUtc(holTz, dateStr, openMin),
            end: localToUtc(holTz, dateStr, closeMin),
            label: 'Special session',
            special: true,
          }],
          holiday: holidayMeta(day),
        };
      }
      return { intervals: [], holiday: holidayMeta(day) };
    }
    if (weekend) return { intervals: [], holiday: null };

    const prevDate = addDays(dateStr, -1);
    const prevHoliday = findHolidayDay(exchange, prevDate, product);
    const prevReopenMin = prevHoliday?.reopen ? parseClock(prevHoliday.reopen) : null;
    const startUtc = prevReopenMin != null
      ? localToUtc(holTz, prevDate, prevReopenMin)
      : localToUtc(def.tz, prevDate, def.openMinute);

    let endUtc = localToUtc(def.tz, dateStr, def.closeMinute);
    let earlyClose = false;
    if (day?.type === 'early-close') {
      const closeMin = parseClock(day.close);
      if (closeMin != null) {
        endUtc = localToUtc(holTz, dateStr, closeMin);
        earlyClose = true;
      }
    }
    return {
      intervals: endUtc > startUtc ? [{ start: startUtc, end: endUtc, label: earlyClose ? 'Early close' : 'Globex', earlyClose }] : [],
      holiday: holidayMeta(day),
    };
  }

  // Standard intraday sessions: New York, London, Tokyo
  const day = findHolidayDay(exchange, dateStr);
  if (day) {
    if (day.type === 'closed') return { intervals: [], holiday: holidayMeta(day) };
    if (day.type === 'special') {
      const openMin = parseClock(day.open);
      const closeMin = parseClock(day.close);
      if (openMin != null && closeMin != null && closeMin > openMin) {
        return {
          intervals: [{
            start: localToUtc(holTz, dateStr, openMin),
            end: localToUtc(holTz, dateStr, closeMin),
            label: 'Special session',
            special: true,
          }],
          holiday: holidayMeta(day),
        };
      }
      return { intervals: [], holiday: holidayMeta(day) };
    }
    if (day.type === 'early-close' && !weekend) {
      const closeMin = parseClock(day.close);
      const cutoffUtc = closeMin != null ? localToUtc(holTz, dateStr, closeMin) : Infinity;
      const intervals = [];
      for (const seg of def.intervals) {
        const start = localToUtc(def.tz, dateStr, seg.start);
        const end = Math.min(localToUtc(def.tz, dateStr, seg.end), cutoffUtc);
        if (end > start) {
          intervals.push({ start, end, label: seg.label, earlyClose: end === cutoffUtc, breakAfter: !!seg.breakAfter && end < cutoffUtc });
        }
      }
      return { intervals, holiday: holidayMeta(day) };
    }
  }

  if (weekend) return { intervals: [], holiday: null };
  return {
    intervals: def.intervals.map(seg => ({
      start: localToUtc(def.tz, dateStr, seg.start),
      end: localToUtc(def.tz, dateStr, seg.end),
      label: seg.label,
      breakAfter: !!seg.breakAfter,
    })),
    holiday: null,
  };
}

/**
 * Format a duration in milliseconds as a human-readable countdown.
 * Rounds up partial seconds so an active session never displays "0s" before closing.
 */
export function formatCountdown(ms, { long = false } = {}) {
  const totalSec = ms > 0 ? Math.ceil(ms / 1000) : 0;
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;

  if (days > 0) {
    if (long) return `${days}d ${hours}h ${pad2(mins)}m`;
    return mins > 0 && days === 1 && hours === 0 ? `1d ${mins}m` : `${days}d ${hours}h`;
  }
  if (hours > 0) {
    if (long) return `${hours}h ${pad2(mins)}m ${pad2(secs)}s`;
    return mins > 0 ? `${hours}h ${pad2(mins)}m` : `${hours}h`;
  }
  if (mins > 0) {
    return `${mins}m ${pad2(secs)}s`;
  }
  return `${secs}s`;
}

export function formatLocalClock(now, tz) {
  const p = localParts(now, tz);
  return `${pad2(p.h)}:${pad2(p.mi)}:${pad2(p.s)}`;
}

function formatRangeInTz(intervals, tz, abbr) {
  if (!intervals.length) return 'Closed today';
  const fmt = ts => {
    const p = localParts(ts, tz);
    return `${pad2(p.h)}:${pad2(p.mi)}`;
  };
  return intervals.map(iv => `${fmt(iv.start)}–${fmt(iv.end)}`).join(', ') + ' ' + abbr;
}

/**
 * Evaluate one session at instant `now` (epoch ms UTC).
 */
export function evaluateSession(id, now = Date.now(), opts = {}) {
  const def = SESSIONS[id];
  if (!def) throw new Error(`Unknown session: ${id}`);

  const evalOpts = def.kind === 'globex' ? { ...opts, _cmeTradeDate: cmeCurrentTradeDate(now) } : opts;
  const localDate = exchangeDate(now, def.tz);
  const tradeDate = def.kind === 'globex' ? evalOpts._cmeTradeDate : localDate;
  const tzOffsetMs = tzOffset(def.tz, now);
  const isDst = isDstAt(def.tz, now);
  const tzAbbr = tzShortName(def.tz, now);
  const tzOffsetLabel = tzLabel(def.tz, now);
  const p = localParts(now, def.tz);
  const localHM = `${pad2(p.h)}:${pad2(p.mi)}`;
  const localTime = `${localHM}:${pad2(p.s)}`;

  // Collect exact UTC intervals over [localDate - 1, localDate + LOOKAHEAD_DAYS]
  const allIntervals = [];
  let tradeDayMeta = null;
  let localDayMeta = null;
  let nextDayMeta = null;
  const nextLocalDate = addDays(localDate, 1);
  for (let offset = -1; offset <= LOOKAHEAD_DAYS; offset++) {
    const d = addDays(localDate, offset);
    const info = intervalsForDate(id, d, evalOpts);
    if (d === tradeDate) tradeDayMeta = info;
    if (d === localDate) localDayMeta = info;
    if (d === nextLocalDate) nextDayMeta = info;
    for (const iv of info.intervals) allIntervals.push({ ...iv, tradeDate: d });
  }
  allIntervals.sort((a, b) => a.start - b.start);

  const active = allIntervals.find(iv => iv.start <= now && now < iv.end) || null;
  const next = allIntervals.find(iv => iv.start > now) || null;
  const todayMeta = def.kind === 'globex' ? (tradeDayMeta || localDayMeta) : localDayMeta;
  const todayIntervals = todayMeta?.intervals || [];
  let holiday = todayMeta?.holiday || (def.kind === 'globex' ? localDayMeta?.holiday : null) || null;

  const open = !!active;
  let state;
  let stateLabel;
  let tone;
  let nextEvent;
  let nextAt;

  if (open) {
    if (active.special) {
      state = 'special';
      stateLabel = 'Special';
      tone = 'warn';
    } else if (active.earlyClose) {
      state = 'early-close';
      stateLabel = 'Early close';
      tone = 'warn';
    } else {
      state = 'open';
      stateLabel = 'Open';
      tone = 'on';
    }
    nextEvent = active.breakAfter ? 'break' : 'close';
    nextAt = active.end;
  } else {
    // Check if we are between two intraday intervals on the same trade date (e.g. Tokyo lunch break)
    const intradayBreak = todayIntervals.length > 1 && todayIntervals.some((iv, i) => {
      const following = todayIntervals[i + 1];
      return following && now >= iv.end && now < following.start;
    });
    const nextIsSoon = next && (next.start - now) <= 65 * MINUTE;
    const globexMaint = def.kind === 'globex'
      && p.dow >= 1 && p.dow <= 4
      && p.h === 17
      && nextIsSoon
      && !(tradeDayMeta?.holiday?.type === 'closed')
      && !(localDayMeta?.holiday?.type === 'closed');
    const globexHolidayAhead = def.kind === 'globex'
      && p.dow >= 1 && p.dow <= 4
      && p.h === 17
      && !nextIsSoon
      && nextDayMeta?.holiday?.type === 'closed';
    if (globexHolidayAhead) holiday = nextDayMeta.holiday;

    if (intradayBreak) {
      state = 'break';
      stateLabel = 'Break';
      tone = 'warn';
      nextEvent = 'reopen';
    } else if (holiday?.type === 'closed') {
      state = 'holiday';
      stateLabel = 'Holiday';
      tone = 'off';
      nextEvent = 'open';
    } else if (holiday?.type === 'early-close' && todayIntervals.length && now >= todayIntervals[todayIntervals.length - 1].end && (!isWeekendDate(localDate))) {
      state = 'holiday';
      stateLabel = 'Early close';
      tone = 'off';
      nextEvent = 'reopen';
    } else if (globexMaint) {
      state = 'maintenance';
      stateLabel = 'Maintenance';
      tone = 'warn';
      nextEvent = 'reopen';
    } else if (
      (def.kind === 'globex' && (p.dow === 6 || (p.dow === 0 && p.h < 18) || (p.dow === 5 && p.h >= 17)))
      || (def.kind !== 'globex' && isWeekendDate(localDate))
    ) {
      state = 'weekend';
      stateLabel = 'Weekend';
      tone = 'off';
      nextEvent = 'open';
    } else {
      state = 'closed';
      stateLabel = 'Closed';
      tone = 'off';
      nextEvent = 'open';
    }
    nextAt = next ? next.start : null;
  }

  const remainingMs = nextAt != null ? Math.max(0, nextAt - now) : null;
  const countdown = remainingMs != null ? formatCountdown(remainingMs) : '—';
  const countdownLong = remainingMs != null ? formatCountdown(remainingMs, { long: true }) : '—';
  const verb = nextEvent === 'close' ? 'Closes' : nextEvent === 'break' ? 'Break' : nextEvent === 'reopen' ? 'Reopens' : 'Opens';
  const countdownText = remainingMs != null ? `${verb} in ${countdown}` : 'Schedule unavailable';

  const progress = open && active.end > active.start
    ? Math.max(0, Math.min(1, (now - active.start) / (active.end - active.start)))
    : null;

  const exchange = resolveExchangeCalendar(opts.holidays, def);
  const year = localDate.slice(0, 4);
  let calendarStatus = 'unconfigured';
  let warning = null;
  let nextHoliday = null;
  if (exchange) {
    if (yearLoaded(exchange, year)) {
      calendarStatus = 'loaded';
      const upcoming = upcomingRows(exchange, localDate, 2);
      const nh = upcoming.find(r => r.date > localDate) || (upcoming[0]?.date === localDate ? upcoming[0] : null);
      if (nh) {
        nextHoliday = {
          date: nh.date,
          name: nh.name,
          type: nh.type,
          relative: relativeDay(localDate, nh.date),
          longDate: longDate(nh.date),
        };
      }
    } else {
      calendarStatus = 'unloaded-year';
      warning = `${year} holidays not loaded`;
    }
  }

  const fo = def.kind === 'nse' ? nseOptions(opts) : false;
  const venue = def.kind === 'nse'
    ? (fo ? 'NSE F&O' : 'NSE Cash')
    : def.kind === 'globex'
      ? (cmeProductOf(opts) === 'metals' ? 'CME Globex · Metals' : 'CME Globex · Equity')
      : def.venue;

  const regularHoursLabel = def.kind === 'nse'
    ? `${hhmm(def.openMinute)}–${hhmm(nseClose(localDate, fo))} ${tzAbbr}`
    : def.kind === 'globex'
      ? `18:00–17:00 ${tzAbbr}`
      : def.intervals.map(iv => `${hhmm(iv.start)}–${hhmm(iv.end)}`).join(', ') + ' ' + tzAbbr;

  const hoursLabel = todayIntervals.length
    ? formatRangeInTz(todayIntervals, def.tz, tzAbbr)
    : (holiday?.type === 'closed' ? `Closed · ${holiday.name}` : regularHoursLabel);

  return {
    id: def.id,
    name: def.name,
    short: def.short,
    venue,
    tz: def.tz,
    tzAbbr,
    tzOffsetLabel,
    tzOffsetMs,
    isDst,
    localDate,
    localTime,
    localHM,
    open,
    state,
    stateLabel,
    tone,
    nextEvent,
    nextAt,
    remainingMs,
    countdown,
    countdownLong,
    countdownText,
    currentInterval: active ? { start: active.start, end: active.end, label: active.label } : null,
    todayIntervals: todayIntervals.map(iv => ({ start: iv.start, end: iv.end, label: iv.label })),
    hoursLabel,
    regularHoursLabel,
    progress,
    holiday,
    nextHoliday,
    calendarStatus,
    warning,
  };
}

export function evaluateAllSessions(now = Date.now(), opts = {}) {
  const ids = opts.ids || SESSION_IDS;
  return ids.map(id => evaluateSession(id, now, opts));
}

/**
 * Compute session window segments projected onto the 24-hour UTC day containing `now`.
 * Returns segments as fractional [startFrac, endFrac] in [0, 1] for rendering the timeline bar.
 */
export function utcDaySegments(id, now = Date.now(), opts = {}) {
  const dayStart = Math.floor(now / DAY) * DAY;
  const dayEnd = dayStart + DAY;
  const def = SESSIONS[id];
  if (!def) return [];
  const evalOpts = def.kind === 'globex' ? { ...opts, _cmeTradeDate: cmeCurrentTradeDate(now) } : opts;
  const centerDate = exchangeDate(now, def.tz);
  const segs = [];
  for (let offset = -1; offset <= 2; offset++) {
    const info = intervalsForDate(id, addDays(centerDate, offset), evalOpts);
    for (const iv of info.intervals) {
      const a = Math.max(dayStart, iv.start);
      const b = Math.min(dayEnd, iv.end);
      if (b > a) segs.push({ startFrac: (a - dayStart) / DAY, endFrac: (b - dayStart) / DAY, start: a, end: b });
    }
  }
  segs.sort((a, b) => a.start - b.start);
  return segs;
}
