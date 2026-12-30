import { calendars, localClock, toMinute } from './holidays.js';

const OPEN = 555, CLOSE = 930; // 09:15-15:30 IST
export const istDate = ts => new Date(ts + 19800000).toISOString().slice(0, 10);

// `calendar` is "missing" when no NSE holiday list is loaded for the year. The clock still decides `open`,
// so recording continues, but `holiday` is null and `warning` says the day could not be checked.
export function nseSession(ts, calendar = calendars.NSE) {
  const { date, minute } = localClock(ts, 'Asia/Kolkata'), info = calendar.day(date);
  const special = info.kind === 'special' && info.open != null;
  const holiday = info.calendar === 'missing' ? null : info.kind === 'closed' || info.kind === 'special' && !special;
  const openMinute = special ? toMinute(info.open) : OPEN;
  const closeMinute = special ? toMinute(info.close) : info.kind === 'early-close' ? toMinute(info.close) : CLOSE;
  const open = !holiday && (special || !info.weekend) && minute >= openMinute && minute < closeMinute;
  return { date, open, holiday, state: holiday ? 'Market holiday' : open ? special ? 'Special session' : 'Market open' : 'Market closed', minute,
    kind: info.kind, name: info.name, openMinute, closeMinute, calendar: info.calendar,
    warning: info.calendar === 'missing' ? `NSE holidays for ${date.slice(0, 4)} are not loaded` : null };
}
