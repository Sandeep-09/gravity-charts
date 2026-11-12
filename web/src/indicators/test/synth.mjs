// Deterministic synthetic market data for tests: 1-minute NQ-like bars on a 0.25 tick plus the
// trade tape they were built from ([ts, price, size, side, aggId, oid], ascending).

export function synth(nBars, { seed = 42, tick = 0.25, start = Date.UTC(2026, 9, 19, 13, 0), tf = 60000, fillsPerBar = 8 } = {}) {
  let s = seed >>> 0;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const bars = [];
  const trades = [];
  let price = 25000;
  let agg = 1;
  for (let i = 0; i < nBars; i++) {
    const t = start + i * tf;
    const o = price;
    let h = o, l = o, bv = 0, sv = 0;
    for (let k = 0; k < fillsPerBar; k++) {
      price = Math.round((price + (rnd() - 0.5) * 12 * tick) / tick) * tick;
      h = Math.max(h, price);
      l = Math.min(l, price);
      const side = rnd() < 0.5 ? 1 : -1;
      // mostly small prints, a few large ones; an aggressor id usually spans two fills
      const size = 1 + Math.floor(rnd() ** 6 * 120);
      if (k % 2 === 0) agg++;
      trades.push([t + Math.floor((k * tf) / fillsPerBar), price, size, side, agg, 0]);
      if (side > 0) bv += size; else sv += size;
    }
    bars.push({ t, o, h, l, c: price, v: bv + sv, bv, sv, n: fillsPerBar });
  }
  return { bars, trades, tick };
}
