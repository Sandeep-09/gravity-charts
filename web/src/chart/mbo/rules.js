// side means resting bid/ask for icebergs and zones, aggressor for sweeps/orders.
// A threshold on a missing field never matches.
export function matchesAlert(e, rule) {
  if (!e || !['iceberg', 'order', 'sweep', 'absorption'].includes(e.k)) return false;
  if (rule.k && rule.k !== e.k) return false;
  if (rule.side != null && rule.side !== e.side) return false;
  if (rule.status && rule.status !== e.status) return false;
  if (rule.exactOnly && (e.estimate || e.status === 'possible')) return false;
  for (const [key, field] of [['minSize','size'], ['minConf','conf'], ['minRefills','refills'],
    ['minPrices','prices'], ['minIceberg','iceberg']]) {
    if (rule[key] != null && !(Number.isFinite(e[field]) && e[field] >= rule[key])) return false;
  }
  return true;
}

// A complete closed bar spans at most two ticks. At one price, at least
// 100 aggressive contracts must account for >=80% of volume at that price.
// The opposing queue must be visible throughout the bar and finish at or
// above its starting size (holding or refilling). Require consecutive heat
// columns, including both edges. Only evidence in [t, end) may be used.
export function absorptionZones(bar, columns, { end, asOf, tick, res = 1000,
  minSize = 100, share = .8, maxTicks = 2 } = {}) {
  if (!bar || bar.flowCoverage === 'unavailable' || !(asOf >= end && end > bar.t && tick > 0 && res > 0) ||
      !(bar.h >= bar.l && (bar.h - bar.l) / tick <= maxTicks + 1e-8)) return [];
  const samples = columns.filter(c => c.t >= bar.t && c.t < end);
  if (samples.length < 2 || samples[0].t !== bar.t || samples.at(-1).t + res !== end ||
      samples.some((c, i) => i && c.t !== samples[i - 1].t + res)) return [];
  const zones = [];
  for (const [pt, sell, buy] of bar.fp || []) {
    const size = Math.max(sell, buy);
    if (!(sell >= 0 && buy >= 0 && size > 0 && size >= minSize &&
          size >= share * (sell + buy)) || sell === buy) continue;
    const side = sell > buy ? 1 : -1;
    const depth = samples.map(c => c[side === 1 ? 'b' : 'a']?.find(row => row[0] === pt)?.[1]);
    if (!depth.every(v => v > 0) || depth.at(-1) < depth[0]) continue;
    zones.push({ k: 'absorption', id: 'abs:' + bar.t + ':' + pt, t: bar.t, t2: end,
      pt, side, size, start: depth[0], finish: depth.at(-1), estimate: true });
  }
  return zones;
}
