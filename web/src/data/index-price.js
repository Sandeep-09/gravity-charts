import { barTime, lowerBound } from '../util.js';

export function markIndexHistory(bars, tf, root, now = Date.now()) {
  const current = barTime(now, tf, root);
  for (const b of bars) b.restPriceTs = b.t < current ? b.t + tf * 1000 - 1 : Number.isFinite(b.priceTs) ? b.priceTs : -Infinity;
  return bars;
}

// Price observations update OHLC only. Indices have no traded size or footprint.
export function applyIndexPrice(bars, observation, tf, root) {
  const { t: ts, price } = observation;
  if (!Number.isFinite(ts) || !Number.isFinite(price) || price <= 0) return 0;
  const t = barTime(ts, tf, root);
  let b = bars[bars.length - 1], appended = 0;
  if (!b || t > b.t) {
    b = { t, o:price, h:price, l:price, c:price, v:null, bv:null, sv:null, n:0, fp:[], volumeAvailable:false, flowCoverage:'unavailable', cvd:NaN, cvo:NaN };
    bars.push(b); appended = 1;
  } else if (t < b.t) {
    b = bars[lowerBound(bars,t,x=>x.t)];
    if (!b || b.t !== t) return 0;
  }
  if (ts <= (b.restPriceTs ?? -Infinity)) return 0;
  const source = tf >= 60 ? observation.bar : observation.second;
  if (source && source.t >= t && source.t < t + tf * 1000 && [source.o,source.h,source.l].every(Number.isFinite)) {
    b.h = Math.max(b.h, source.h); b.l = Math.min(b.l, source.l);
    if (appended && source.t === t) b.o = source.o;
  }
  b.h = Math.max(b.h,price); b.l = Math.min(b.l,price);
  if (!Number.isFinite(b.priceTs) || ts >= b.priceTs) { b.c = price; b.priceTs = ts; }
  return appended;
}
