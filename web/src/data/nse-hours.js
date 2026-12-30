// NSE closing times in minutes IST. Mirrors regularClose in server/src/nse-session.js; a server test keeps them equal.
const FO_CLOSE = [['2026-12-07', 945], ['2026-08-03', 940]];
export const nseClose = (date, fo = false) => fo ? FO_CLOSE.find(([from]) => date >= from)?.[1] ?? 930 : 930;
export const isNseFutures = meta => meta?.kind === 'FUT' || meta?.root === 'NIFTY';
export const hhmm = minute => String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
