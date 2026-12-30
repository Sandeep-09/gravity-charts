export const LIMIT = 300;
export const BLOCKS = 32;

export function updateEvents(previous, incoming, kind) {
  const byId = new Map(previous.map(e => [e.id, e]));
  for (const e of incoming) {
    if (e.k !== kind) continue;
    const old = byId.get(e.id);
    if (!old || (old.t2 ?? old.t) <= (e.t2 ?? e.t)) byId.set(e.id, e);
  }
  return [...byId.values()].filter(e => kind !== 'strong' || e.active)
    .sort((a, b) => b.t - a.t).slice(0, LIMIT);
}

export function selectLarge(events, { min, side, state }) {
  return events.filter(e => e.size >= min && (!side || e.side === side) && (!state || e.state === state));
}

export function placement(price, tick, side, time) {
  const pt = Math.round(price / tick);
  if (!(tick > 0 && price > 0 && Number.isSafeInteger(pt)) || Math.abs(price / tick - pt) > 1e-7)
    throw Error('Choose a price on the tick grid.');
  const place = { side, pt };
  if (time) {
    place.t = Date.parse(time + 'Z');
    if (!Number.isFinite(place.t)) throw Error('Choose a valid UTC time.');
  }
  return place;
}

// Custom radii are sampled locally. Never apply an order-size filter to level totals.
export function weightedBook({ bids, asks, ts }, ticks, { min = 0, max = null } = {}) {
  const gap = [ts, null, null, null];
  if (!bids.length || !asks.length || bids[0][0] >= asks[0][0] || !(ticks > 0)) return gap;
  const mid = (bids[0][0] + asks[0][0]) / 2;
  function sum(levels) {
    let total = 0;
    for (const [pt, size, count, rows] of levels) {
      const weight = 1 - Math.abs(pt - mid) / ticks;
      if (weight <= 0) break;
      if (!min && max == null) total += size * weight;
      else {
        if (!rows || count !== rows.length || rows.reduce((n, r) => n + r[1], 0) !== size) return NaN;
        for (const [, qty] of rows) if (qty >= min && (max == null || qty <= max)) total += qty * weight;
      }
    }
    return total;
  }
  const bid = sum(bids), ask = sum(asks);
  return bid > 0 && ask > 0 ? [ts, bid, ask, (bid - ask) / (bid + ask)] : gap;
}

export function mergePoints(history, live) {
  const points = new Map();
  for (const p of [...history, ...live]) if (Number.isFinite(p[0])) points.set(p[0], p);
  return [...points.values()].sort((a,b) => a[0] - b[0]).slice(-600);
}

export function segments(points) {
  const result = [];
  let run;
  for (const p of points) {
    if (!p.slice(1).every(Number.isFinite)) { run = null; continue; }
    if (!run || p[0] - run.at(-1)[0] > 1500) result.push(run = []);
    run.push(p);
  }
  return result;
}
