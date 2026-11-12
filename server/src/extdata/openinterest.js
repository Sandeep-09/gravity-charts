// No open-interest source is configured for this feed. Report the integration gap explicitly.
import { rootOf } from '../config.js';
export const OI_UNAVAILABLE = 'Open interest unavailable for this feed';
export function openInterest(symbol) {
  return { status: 'unavailable', reason: OI_UNAVAILABLE, symbol: rootOf(symbol), provider: null,
    checked: { feed: 'No supported open-interest field is configured in the current feed adapter' } };
}
