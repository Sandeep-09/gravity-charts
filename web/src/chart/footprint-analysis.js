import { lowerBound, nextBarTime } from '../util.js';
import { rowImbalance } from './footprint-imbalance.js';
import { anchoredPeriods, barStep, periodStart } from '../indicators/lib/coverage.js';

export function shade(ratio, steps) {
  const value = Math.max(0, Math.min(1, ratio));
  return steps > 0 ? Math.ceil(value * steps) / steps : value;
}

// Big trades are already aggregated by the feed. Never infer trade size from a price total.
export function bigRows(trades, bar, tf, root, tick) {
  const rows = [], end = nextBarTime(bar.t, tf, root);
  for (let i = lowerBound(trades, bar.t, r => r[0]); i < trades.length && trades[i][0] < end; i++) {
    const [, price, size, side] = trades[i];
    if (Number.isFinite(price) && size > 0 && (side === 1 || side === -1))
      rows.push([Math.round(price / tick), side < 0 ? size : 0, side > 0 ? size : 0]);
  }
  return rows.sort((a, b) => a[0] - b[0]);
}

export function metric(name, sell, buy) {
  switch (name) {
    case 'Bid': return sell;
    case 'Ask': return buy;
    case 'Delta': return buy - sell;
    case 'Absolute delta': return Math.abs(buy - sell);
    case 'Delta %': return buy + sell ? Math.round(100 * (buy - sell) / (buy + sell)) : NaN;
    default: return sell + buy;
  }
}

export function analyzeRows(fr, opt) {
  const { rows, m, g, src } = fr;
  const cells = new Map();
  // Test the actual extreme ticks. Aggregating adjacent one-sided ticks can fake an auction.
  const extremes = [src[0], src.at(-1)];
  for (const [k, s, b] of rows) {
    const flags = rowImbalance(m, k, g, opt.imbRatio, opt.imbMin, opt.imbRule === 'Same price', opt.skipEmpty);
    const high = k === rows.at(-1)[0], low = k === rows[0][0];
    const auction = (high || low) && extremes.some(([pt, bid, ask]) => pt >= k && pt < k + g && bid > 0 && ask > 0);
    const match = metric(opt.filterMetric, s, b) >= opt.filterMin;
    cells.set(k, { ...flags, high, low, auction, visible: opt.filter !== 'Show only' || match,
      highlight: opt.filter === 'Highlight' && match, stacked: false });
  }
  if (opt.stack >= 2) for (const side of ['buy', 'sell']) {
    let count = 0, last;
    for (const [k, cell] of cells) {
      count = cell[side] ? (k === last + g ? count + 1 : 1) : 0;
      if (count === opt.stack) for (let j = 1; j < count; j++) cells.get(k - j * g).stacked = true;
      if (count >= opt.stack) cell.stacked = true;
      last = k;
    }
  }
  if (opt.search && opt.search !== 'Off') for (const [k, s, b] of rows) {
    const c = cells.get(k);
    const rule = { Any: true, 'Buy imbalance': c.buy, 'Sell imbalance': c.sell,
      Stack: c.stacked, 'Unfinished auction': c.auction }[opt.search];
    c.found = rule && s + b >= opt.searchVolume && Math.abs(b - s) >= opt.searchDelta;
  }
  return cells;
}

// Extend only through the last displayed bar. Retest the entire grouped price interval,
// including on price-only bars. The newest origin wins when multiple rules coincide.
export function advanceLevels(levels, bar, fr, i, tick, opt) {
  const lo = Math.round(bar.l / tick), hi = Math.round(bar.h / tick);
  for (const [k, level] of levels) if (lo < k + level.g && hi >= k) levels.delete(k);
  if (!fr) return;
  for (const [k, c] of fr.cells) {
    if (!c.visible) continue;
    const kind = opt.nakedImb && (c.buy || c.sell) ? (c.buy ? 'Ask' : 'Bid')
      : opt.nakedAuction && c.auction ? 'Auction' : opt.nakedPoc && k === fr.va?.poc ? 'POC' : null;
    if (kind) {
      levels.set(k, { k, g: fr.g, i, kind });
      if (levels.size > opt.levelLimit) levels.delete(levels.keys().next().value);
    }
  }
}

// Running scales keep closed bars stable as the current session develops.
export function sessionScales(bars, root, tf, a, b, getFrame) {
  const scales = new Map();
  for (const period of anchoredPeriods(bars, 'session', root, barStep(bars, tf))) {
    if (period.last < a || period.first > b || !period.startKnown || period.t > periodStart(period.t, 'session', root)) continue;
    let maximum = 0;
    for (let i = period.first; i <= Math.min(period.last, b); i++) {
      if (period.mixedAt === i || (i > period.first && bars[i].t > nextBarTime(bars[i-1].t, tf, root))) break;
      const frame = getFrame(i);
      if (!frame) break;
      maximum = Math.max(maximum, frame.maxCell);
      if (i >= a) scales.set(i, maximum);
    }
  }
  return scales;
}
