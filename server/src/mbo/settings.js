// Named thresholds for the order-by-order engine. The rules and the starting values are our own; they
// were chosen from small samples and need tuning on full recorded sessions.
// Override with GC_MBO_SETTINGS, for example '{"sweepMinPrices":4,"GC":{"sweepMinPrices":3}}'.

export const MBO_DEFAULTS = Object.freeze({
  // Order life
  matchMs: 250,              // a size drop waits this long for its trade print before it counts as pulled
  goneKeepMs: 2000,          // a filled order is remembered this long, so a refill under the same id is recognised
  timeGapMs: 15000,          // no recorded line at all for this long is a gap
  maxOrders: 100000,         // resting and just-gone orders kept per symbol; farthest prices are dropped first
  lifeMinSize: 20,           // added/resized/traded/pulled events are saved for orders at least this large

  // Icebergs
  likelyRefillMs: 300,       // a same-size order must replace a filled one this fast
  likelyMinShown: 2,         // one-lots are too common to be evidence
  likelyMinRefills: 3,
  likelyIdleMs: 10000,       // a chain with no fill or refill for this long has ended

  // Aggressor orders and sweeps (aggressor ids can be reused, so a pause ends the order)
  aggGapMs: 100,             // largest pause between two fills of one aggressor order
  aggMaxMs: 1000,            // longest life of one aggressor order
  sweepMinPrices: 3,
  sweepMinSize: 1,
  orderMinSize: 5,           // joined orders below this are not saved, unless they hit an iceberg

  // Pulling and stacking
  flowWindowsMs: Object.freeze([1000, 5000, 30000]),
  flowMaxEntries: 262144,    // size changes remembered per symbol (power of two)
  flowPushMs: 1000,
  flowTicks: 40,             // prices each side of the touch in live frames and saved history
  flowStoreMs: 10000,        // width of one saved pulling/stacking column

  // Estimates for feeds with sizes per price only
  estMatchMs: 1000,
  estGapMs: 5000,
  burstGapMs: 1000,
  burstMaxMs: 3000,
  burstMinPrices: 3,
  reloadIdleMs: 10000,
  reloadMinRatio: 2,         // traded size against the largest size shown
  reloadMinRefills: 2,

  // Queue
  queueLogMax: 50000,        // departures remembered per symbol, for volume ahead (40 bytes each)
  viewPushMs: 250,           // fastest a live view is sent

  // Large orders (switches are 1 or 0)
  largeOn: 1,
  largeMinSize: 50,          // displayed size of one order
  largeEmitMs: 250,          // changes of one order are gathered this long
  largeMaxActive: 2000,      // followed at once per symbol
  estLargeTimes: 5,          // sizes per price only: against the middle size of the shown levels on that side
  estLargeMinSize: 0,
  estLargeMinLevels: 5,      // fewer levels than this say nothing about what is usual

  // Strong levels
  strongOn: 1,
  strongMinOrders: 8,        // 20 marked nothing in recorded NQ and GC mornings; 8 marks about 15 an hour
  strongMinAgeMs: 60000,     // the oldest order there rests at least this long
  strongHoldMs: 30000,       // all tests passed without a break for this long
  strongTimes: 3,            // size against the middle size of the levels on that side
  strongMarks: 3,            // marks a side
  strongTicks: 40,           // prices from the touch looked at
  strongMinLevels: 5,
  strongEvalMs: 1000,

  // Size-filtered depth and liquidity; history lives in memory, only for filters in use
  depthColMs: 1000,
  depthTicks: 100,           // prices each side of the touch in history
  depthHistoryCols: 3600,
  depthMaxFilters: 4,        // of each of the two tools, per symbol
  depthKeepMs: 300000,       // history is dropped this long after its last use
  liqTicks: 20,              // weight falls to nothing this far from the mid price
  estLiqTicks: 100,          // the same for NSE, where shown levels lie further apart
  liqPoints: 7200,

  // Stop runs: a guess, off until checked on real recordings with bench/mbo-stops.js
  stopOn: 0,
  stopAgeMs: 5000,           // an aggressor is "old" when its ID is below every ID given out before this long ago
  stopRefMs: 60000,          // new orders looked back at
  stopMinOrdered: 0.9,       // share of new orders whose IDs must rise with time, or nothing is judged
  stopGapMs: 500,            // largest pause inside one run
  stopMinOrders: 5,
  stopMinSize: 10,
  stopMinPrices: 2,
  stopMinShare: 0.5,         // of all aggressor orders on that side during the run
  stopCountUnseen: 0,        // 1 also counts orders never in the book whose ID is not old (most market orders)

  // Confidence
  lossyPenalty: 0.15,        // taken off while the recorder reports dropped updates
});

export function mboSettings(root, overrides = {}) {
  const out = { ...MBO_DEFAULTS };
  for (const src of [overrides, overrides?.[root]]) {
    if (!src || typeof src !== 'object') continue;
    for (const k of Object.keys(MBO_DEFAULTS)) {
      const v = src[k];
      if (k === 'flowWindowsMs') { if (Array.isArray(v) && v.length === 3 && v.every((x, i) => x > 0 && (!i || x > v[i - 1]))) out[k] = v; }
      else if (Number.isFinite(v) && v >= 0) out[k] = v;
    }
  }
  return out;
}
