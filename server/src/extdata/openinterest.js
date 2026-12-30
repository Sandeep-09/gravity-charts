// The feed carries no live open interest. The weekly CFTC total is the fourth value of each
// /api/ext/cot point, which the Open Interest indicator reads; it is not repeated here as if it were live.
import { rootOf } from '../config.js';
export const OI_UNAVAILABLE = 'Open interest unavailable for this feed';
export function openInterest(symbol) {
  return { status: 'unavailable', reason: OI_UNAVAILABLE, symbol: rootOf(symbol), provider: null,
    checked: { feed: 'No supported open-interest field is configured in the current feed adapter' },
    weekly: '/api/ext/cot' };
}
