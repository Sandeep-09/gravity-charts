// What each order-by-order tool can do for a symbol, with a one-line reason a person can read.
import { MBO_DEFAULTS } from './settings.js';

const same = (mode, reason) => ({ mode, reason });

const TOOLS = ['icebergs', 'sweeps', 'flow', 'orders', 'large', 'queue', 'strong', 'depth', 'liquidity', 'alerts', 'stopruns'];
const OFF = 'Switched off in this server\'s settings.';

/** m: a symbol row or registry metadata ({provider, kind, depthAvailable}). settings: the symbol's thresholds. */
export function mboCapabilities(m, enabled = true, settings = MBO_DEFAULTS) {
  const all = (mode, reason) => Object.fromEntries(TOOLS.map((k) => [k, same(mode, reason)]));
  if (!enabled) return all('unavailable', 'The order-by-order engine is switched off on this server.');
  if (!m) return all('unavailable', 'Unknown symbol.');
  if (m.kind === 'INDEX' || m.depthAvailable === false) return all('unavailable', 'An index has a price only: no order book and no trades.');
  if (m.provider === 'Dhan') return {
    icebergs: same('estimate', 'Estimate: possible reloads seen from sizes per price; this feed has no order IDs.'),
    sweeps: same('estimate', 'Estimate: fast one-way bursts of prints; this feed has no order IDs.'),
    flow: same('estimate', 'Estimate: from size changes per price between book updates.'),
    orders: same('unavailable', 'This feed has no order IDs, so fills cannot be joined into orders.'),
    large: settings.largeOn ? same('estimate', 'Estimate: unusually large sizes at one price; each may be many orders.') : same('unavailable', OFF),
    queue: same('unavailable', 'This feed has no order IDs, so single orders in a queue cannot be seen.'),
    strong: same('unavailable', 'This feed gives no order count or order age per price that could prove a strong level.'),
    depth: same('unavailable', 'This feed has no order IDs, so depth cannot be filtered by order size.'),
    liquidity: same('estimate', 'Estimate: only the few price levels this feed shows, and no order size filter.'),
    alerts: same('estimate', 'Estimate: inputs for alerts come from size changes and prints, not from order IDs.'),
    stopruns: same('unavailable', 'This feed has no order IDs, so waiting stops cannot be told from other orders.'),
  };
  return {
    icebergs: same('exact', 'Confirmed marks follow one order ID; likely marks are refills under new IDs.'),
    sweeps: same('exact', 'Fills joined by the aggressor order ID.'),
    flow: same('exact', 'Each order is followed by ID, with traded size removed first.'),
    orders: same('exact', 'Fills joined by the aggressor order ID.'),
    large: settings.largeOn ? same('exact', 'Each large order is followed by ID until it trades or is pulled.') : same('unavailable', OFF),
    queue: same('exact', 'Orders by ID in feed order; volume ahead assumes an order made larger goes to the back.'),
    strong: settings.strongOn ? same('exact', 'Order count, age and size per price are read from order IDs; the limits are starting values.') : same('unavailable', OFF),
    depth: same('exact', 'Counts single orders by their displayed size; hidden size is not included.'),
    liquidity: same('exact', 'Displayed depth weighted by distance from the mid price, with an order size filter.'),
    alerts: same('exact', 'Resting, traded, added and pulled size per price at one moment; the browser applies the rules.'),
    stopruns: settings.stopOn ? same('estimate', 'Estimate: bursts of aggressors with old order IDs; the feed never says which orders were stops.')
      : same('unavailable', 'Switched off: an unproven estimate that must first be checked on recordings.'),
  };
}

/** 'exact', 'estimate' or 'unavailable' for the symbol as a whole. */
export const mboMode = (caps) => caps.flow.mode;
