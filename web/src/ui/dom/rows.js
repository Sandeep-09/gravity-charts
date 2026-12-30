import { groupPriceRows } from '../../chart/footprint-grid.js';
import { rowImbalance } from '../../chart/footprint-imbalance.js';

export const group = (pt, step) => Math.floor(pt / step) * step;

export function profileRows(source, step, unit = 1) {
  const rows = groupPriceRows(source, step).filter(([, s, b]) => s + b > 0);
  const levels = new Map(), sides = new Map();
  let peak = 0, total = 0, running = 0, peakIndex = 0;
  for (const [i, [pt, sell, buy]] of rows.entries()) {
    const volume = buy + sell, delta = buy - sell;
    running += delta;
    total += volume;
    if (volume > peak) { peak = volume; peakIndex = i; }
    sides.set(pt, [sell, buy]);
    levels.set(pt, { buy, sell, volume, delta, running });
  }
  if (!peak) return { levels, peak };
  // Same 70% expansion as the profile endpoint. Equal neighbours favour the lower price.
  let lo = peakIndex, hi = peakIndex, included = peak;
  const size = i => levels.get(rows[i]?.[0])?.volume ?? -1;
  while (included < total * .7) {
    included += size(lo - 1) >= size(hi + 1) ? size(--lo) : size(++hi);
  }
  const poc = rows[peakIndex][0], val = rows[lo][0], vah = rows[hi][0];
  for (const [pt, row] of levels) {
    row.imbalance = rowImbalance(sides, pt, step);
    row.valueArea = pt >= val && pt <= vah;
  }
  // A single print here means just one unit at the actual session high or low.
  const extremes = step === 1 ? rows : groupPriceRows(source, 1).filter(([, s, b]) => s + b > 0);
  for (const [pt, s, b] of [extremes[0], extremes.at(-1)]) {
    if (s + b === unit) levels.get(group(pt, step)).single = true;
  }
  return { levels, peak, poc, val, vah };
}

export function depthRows(book, step) {
  const levels = new Map();
  let peak = 0;
  for (const side of ['bids', 'asks']) {
    for (const [pt, size, count] of book?.[side] || []) {
      const key = group(pt, step);
      const row = levels.get(key) || { bids: 0, asks: 0, count: 0, bidsMax: 0, asksMax: 0 };
      row[side] += size;
      const maxKey = side + 'Max';
      row[maxKey] = Math.max(row[maxKey], size);
      row.count = row.count != null && Number.isFinite(count) ? row.count + count : null;
      peak = Math.max(peak, row[side]);
      levels.set(key, row);
    }
  }
  return { levels, peak };
}

// History columns have a single pair. Live snapshots declare the order of pairs.
export function flowRows(frame, step, ms, scale = 1) {
  const levels = new Map();
  if (!frame) return levels;
  const index = frame.windows ? frame.windows.indexOf(ms) : 0;
  if (index < 0) return levels;
  const offset = 1 + index * 2;
  for (const side of ['b', 'a']) {
    for (const data of frame[side] || []) {
      const pt = group(data[0], step);
      const added = data[offset], pulled = data[offset + 1];
      if (!Number.isFinite(added) || !Number.isFinite(pulled)) continue;
      const row = levels.get(pt) || { added: 0, pulled: 0, net: 0 };
      row.added += added * scale;
      row.pulled += pulled * scale;
      row.net = row.added - row.pulled;
      levels.set(pt, row);
    }
  }
  return levels;
}

export function updateReloads(events, batch) {
  for (const e of batch) {
    if (e.k === 'reset') events.clear();
    if (e.k !== 'iceberg') continue;
    if (e.active === false || !e.refills) events.delete(e.id);
    else events.set(e.id, e);
  }
}
