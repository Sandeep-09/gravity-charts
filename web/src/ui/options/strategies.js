// Compares simple option positions for a price move the user expects, held to expiry. Arithmetic on the quotes only: no
// probability, no fees and no early exit. Every position here has a limited loss, so nothing is sold without cover.
const SIGN = { C: 1, P: -1 };
const worth = (leg, S) => leg.qty * Math.max(0, SIGN[leg.right] * (S - leg.strike));

/** What one contract would cost to buy or bring in when sold. `from` is 'quote' (ask or bid) or 'last'. */
function priceOf(o, qty) {
  if (!o) return null;
  const q = qty > 0 ? o.ask : o.bid;
  if (q > 0) return { px: q, from: 'quote' };
  // no side to trade against in a source that does quote: skip it. A source without quotes has only the last price.
  if (o.bid != null || o.ask != null || !(o.last > 0)) return null;
  return { px: o.last, from: 'last' };
}

/** legs: [{right, strike, qty}] → the position at expiry, or null when a leg has no price. */
export function evaluate(name, view, legs, book, target, multiplier = 1) {
  const priced = legs.map(l => ({ ...l, ...priceOf(book.get(l.strike)?.[l.right === 'C' ? 'call' : 'put'], l.qty) }));
  if (priced.some(l => !(l.px > 0))) return null;
  const cost = priced.reduce((a, l) => a + l.qty * l.px, 0), profit = S => priced.reduce((a, l) => a + worth(l, S), 0) - cost;
  const strikes = [...new Set(legs.map(l => l.strike))].sort((a, b) => a - b), slopeUp = legs.filter(l => l.right === 'C').reduce((a, l) => a + l.qty, 0);
  const corners = [0, ...strikes], values = corners.map(profit), low = Math.min(...values);
  if (slopeUp < 0 || !(low < 0)) return null;                         // unlimited loss, or quotes that promise a sure gain
  const breakEven = [];
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i], pa = values[i], b = corners[i + 1], pb = values[i + 1];
    if (b == null) { if (slopeUp > 0 && pa < 0) breakEven.push(a - pa / slopeUp); }
    else if ((pa < 0) !== (pb < 0)) breakEven.push(a + (b - a) * pa / (pa - pb));
  }
  const at = profit(target), m = multiplier;
  return { name, view, legs: priced, cost: cost * m, maxLoss: -low * m, maxGain: slopeUp > 0 ? null : Math.max(...values) * m, atTarget: at * m, ratio: at / -low,
    breakEven, lastPrices: priced.some(l => l.from === 'last'), profit: S => profit(S) * m };
}

/**
 * rows: the chain of one expiry [{strike, call, put}], spot and target in the option's own price.
 * Best first, by profit at the target for each unit that can be lost. One of each name.
 */
export function findStrategies({ rows, spot, target, multiplier = 1 }) {
  if (!rows?.length || !(spot > 0) || !(target > 0)) return [];
  const book = new Map(rows.map(r => [r.strike, r])), far = k => Math.abs(k / spot - 1);
  // strikes within reach of the move, and at least the nine nearest in a chain with wide steps
  const reach = Math.max(0.03, Math.abs(target / spot - 1) * 1.6, rows.map(r => far(r.strike)).sort((a, b) => a - b)[Math.min(8, rows.length - 1)]), near = rows.map(r => r.strike).filter(k => far(k) <= reach);
  // a wide chain has hundreds of strikes: up to 24 spread evenly, always with those nearest the price and the target
  const every = Math.max(1, Math.ceil(near.length / 24)), closest = p => near.reduce((a, k) => (Math.abs(k - p) < Math.abs(a - p) ? k : a), Infinity);
  const ks = [...new Set([...near.filter((_, i) => i % every === 0), closest(spot), closest(target)])].filter(Number.isFinite).sort((a, b) => a - b);
  const best = new Map(), move = target / spot - 1, flat = Math.abs(move) < 0.0025;
  const add = (name, view, legs) => { const r = evaluate(name, view, legs, book, target, multiplier); if (r && r.atTarget > 0 && !(best.get(name)?.ratio >= r.ratio)) best.set(name, r); };
  const L = (right, strike, qty) => ({ right, strike, qty });
  for (const [i, a] of ks.entries()) {
    if (!flat) add(move > 0 ? 'Long call' : 'Long put', move > 0 ? 'Up' : 'Down', [L(move > 0 ? 'C' : 'P', a, 1)]);
    for (const [j, b] of ks.entries()) {
      if (j <= i) continue;
      if (move > 0 && !flat) { add('Call spread, bought', 'Up', [L('C', a, 1), L('C', b, -1)]); add('Put spread, sold', 'Up or flat', [L('P', b, -1), L('P', a, 1)]); }
      if (move < 0 && !flat) { add('Put spread, bought', 'Down', [L('P', b, 1), L('P', a, -1)]); add('Call spread, sold', 'Down or flat', [L('C', a, -1), L('C', b, 1)]); }
      const c = 2 * b - a;
      if (book.has(c)) add('Butterfly', 'Close to the target', [L('C', a, 1), L('C', b, -2), L('C', c, 1)]);
    }
  }
  const mid = closest(spot);
  if (Number.isFinite(mid)) {
    if (!flat) add('Straddle, bought', 'A large move either way', [L('C', mid, 1), L('P', mid, 1)]);
    else for (const [i, w] of ks.entries()) for (const x of ks.slice(i + 1)) {
      if (!(x < spot)) continue;
      for (const y of ks) for (const z of ks) if (y > spot && z > y) { if (Math.abs((spot - x) - (y - spot)) < spot * 0.004 && Math.abs((x - w) - (z - y)) < spot * 0.002) add('Iron condor', 'Flat', [L('P', w, 1), L('P', x, -1), L('C', y, -1), L('C', z, 1)]); }
    }
  }
  return [...best.values()].sort((a, b) => b.ratio - a.ratio);
}
export const legText = l => `${l.qty > 0 ? 'Buy' : 'Sell'} ${Math.abs(l.qty)} ${l.strike.toLocaleString('en-US')} ${l.right === 'C' ? 'call' : 'put'}`;
