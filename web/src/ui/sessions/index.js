// Public entry point for the Market Sessions strip and pop-up (D20).
export {
  SESSIONS,
  SESSION_IDS,
  addDays,
  evaluateAllSessions,
  evaluateSession,
  findHolidayDay,
  formatCountdown,
  formatLocalClock,
  intervalsForDate,
  isDstAt,
  localToUtc,
  parseClock,
  resolveExchangeCalendar,
  tzShortName,
  utcDayNumber,
  utcDaySegments,
} from './calendar.js';

export {
  DEFAULT_SESSION_PREFS,
  buildEvalOptions,
  loadSessionPrefs,
  normalizeSessionPrefs,
  openSessionsPopup,
  renderPopupHTML,
  renderSessionCardHTML,
  renderTimelineHTML,
  saveSessionPrefs,
} from './popup.js';

export { SessionsStrip, mountSessionsStrip, renderStripHTML } from './strip.js';
