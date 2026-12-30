// What each order-by-order tool can do for a symbol, with a one-line reason a person can read.
const same = (mode, reason) => ({ mode, reason });

/** m: a symbol row or registry metadata ({provider, kind, depthAvailable}). */
export function mboCapabilities(m, enabled = true) {
  const all = (mode, reason) => ({ icebergs: same(mode, reason), sweeps: same(mode, reason), flow: same(mode, reason), orders: same(mode, reason) });
  if (!enabled) return all('unavailable', 'The order-by-order engine is switched off on this server.');
  if (!m) return all('unavailable', 'Unknown symbol.');
  if (m.kind === 'INDEX' || m.depthAvailable === false) return all('unavailable', 'An index has a price only: no order book and no trades.');
  if (m.provider === 'Dhan') return {
    icebergs: same('estimate', 'Estimate: possible reloads seen from sizes per price; this feed has no order IDs.'),
    sweeps: same('estimate', 'Estimate: fast one-way bursts of prints; this feed has no order IDs.'),
    flow: same('estimate', 'Estimate: from size changes per price between book updates.'),
    orders: same('unavailable', 'This feed has no order IDs, so fills cannot be joined into orders.'),
  };
  return {
    icebergs: same('exact', 'Confirmed marks follow one order ID; likely marks are refills under new IDs.'),
    sweeps: same('exact', 'Fills joined by the aggressor order ID.'),
    flow: same('exact', 'Each order is followed by ID, with traded size removed first.'),
    orders: same('exact', 'Fills joined by the aggressor order ID.'),
  };
}

/** 'exact', 'estimate' or 'unavailable' for the symbol as a whole. */
export const mboMode = (caps) => caps.flow.mode;
