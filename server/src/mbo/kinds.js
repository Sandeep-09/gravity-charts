// Event kinds; the database stores the position in this list, so append only.
export const KINDS = Object.freeze(['iceberg', 'sweep', 'order', 'life', 'reset', 'large', 'strong', 'stoprun']);
/** Sent and listed only when a client names them, so clients written before they existed see nothing new. */
export const ASKED_KINDS = Object.freeze(['large', 'strong', 'stoprun']);
/** What `/api/mbo/events` returns when no kinds are named. */
export const DEFAULT_KINDS = Object.freeze(KINDS.filter((k) => k !== 'life' && !ASKED_KINDS.includes(k)));
