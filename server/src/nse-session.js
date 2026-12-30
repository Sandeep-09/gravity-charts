import { calendars, localClock, toMinute } from './holidays.js';

const OPEN = 555, CLOSE = 930; // 09:15-15:30 IST
// Equity derivatives close later than cash. Dated, newest first, so older days keep the hours they traded.
// SEBI circular of 15 Oct 2026: 15:45 from 7 Dec 2026. Expiring index contracts still stop at 15:30.
const FO_CLOSE = [['2026-12-07', 945], ['2026-08-03', 940]];
export const regularClose = (date, segment = 'cash') => segment === 'fo' ? FO_CLOSE.find(([from]) => date >= from)?.[1] ?? CLOSE : CLOSE;
export const istDate = ts => new Date(ts + 19800000).toISOString().slice(0, 10);

// `calendar` is "missing" when no NSE holiday list is loaded for the year. The clock still decides `open`,
// so recording continues, but `holiday` is null and `warning` says the day could not be checked.
export function nseSession(ts, calendar = calendars.NSE, segment = 'cash') {
  const { date, minute } = localClock(ts, 'Asia/Kolkata'), info = calendar.day(date);
  const special = info.kind === 'special' && info.open != null;
  const holiday = info.calendar === 'missing' ? null : info.kind === 'closed' || info.kind === 'special' && !special;
  const openMinute = special ? toMinute(info.open) : OPEN;
  const closeMinute = special ? toMinute(info.close) : info.kind === 'early-close' ? toMinute(info.close) : regularClose(date, segment);
  const open = !holiday && (special || !info.weekend) && minute >= openMinute && minute < closeMinute;
  return { date, open, holiday, state: holiday ? 'Market holiday' : open ? special ? 'Special session' : 'Market open' : 'Market closed', minute,
    kind: info.kind, name: info.name, openMinute, closeMinute, calendar: info.calendar,
    warning: info.calendar === 'missing' ? `NSE holidays for ${date.slice(0, 4)} are not loaded` : null };
}
