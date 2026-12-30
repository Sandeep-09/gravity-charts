// The one diagonal imbalance rule, shared by the footprint drawing and the Footprint Imbalance Count indicator.
//
// Aggressive buying at a row is compared with aggressive selling one row below; selling is compared with
// buying one row above. The volume is an imbalance when it is at least `minimum` and at least `ratio` times
// the opposing volume. An opposing row that is missing or has no trades counts as 1, so a one-sided price
// is an imbalance once it reaches both the minimum and the ratio.
export const IMB_RATIO = 3, IMB_MIN = 2;

const beats = (volume, opposing, ratio, minimum) => volume >= minimum && volume >= ratio * Math.max(opposing || 0, 1);

/**
 * Imbalances of the row starting at tick `key`.
 * `rows` is Map(key -> [sell, buy]) and `step` is the row height in ticks, so grouped rows compare with their neighbours.
 */
export function rowImbalance(rows, key, step = 1, ratio = IMB_RATIO, minimum = IMB_MIN) {
  const row = rows.get(key);
  if (!row) return { buy: false, sell: false };
  const r = +ratio || IMB_RATIO, m = +minimum || IMB_MIN;
  return { buy: beats(row[1], rows.get(key - step)?.[0], r, m), sell: beats(row[0], rows.get(key + step)?.[1], r, m) };
}
