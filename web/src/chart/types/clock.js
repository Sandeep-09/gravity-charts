// 12-hour clock for the chart's own times. The 24-hour texts come from util.js unchanged.
import { fmtHM, fmtHMS, fmtCrosshairTime } from '../../util.js';

/** "13:05" → "1:05 PM", "00:30:09" → "12:30:09 AM"; text around the time is kept. */
export const to12 = text => text.replace(/\b([01]\d|2[0-3])(:\d{2}(?::\d{2})?(?:\.\d+)?)/, (_, h, rest) => `${+h % 12 || 12}${rest} ${+h < 12 ? 'AM' : 'PM'}`);
const wrap = f => (on, ...args) => on ? to12(f(...args)) : f(...args);
/** `ms` adds milliseconds. */
const hms = (t, tz, ms) => fmtHMS(t, tz) + (ms ? '.' + String(t % 1000).padStart(3, '0') : '');
export const clockHM = wrap(fmtHM), clockHMS = wrap(hms), clockCrosshair = wrap(fmtCrosshairTime);
