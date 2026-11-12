import fs from 'node:fs';
const calendar = JSON.parse(fs.readFileSync(process.env.GC_NSE_HOLIDAYS || new URL('../data/nse-holidays.json', import.meta.url), 'utf8'));
const holidays = new Set(calendar.dates);
export const istDate = ts => new Date(ts + 19800000).toISOString().slice(0, 10);
export function nseSession(ts) {
  const d = new Date(ts + 19800000), minute = d.getUTCHours() * 60 + d.getUTCMinutes();
  const holiday = holidays.has(istDate(ts));
  const weekday = d.getUTCDay() !== 0 && d.getUTCDay() !== 6;
  const open = !holiday && weekday && minute >= 555 && minute < 930;
  return { date: istDate(ts), open, holiday, state: holiday ? 'Market holiday' : open ? 'Market open' : 'Market closed', minute };
}
