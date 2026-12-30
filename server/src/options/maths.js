// Option maths. Black-Scholes with zero rates and dividends; every function is pure.
// A value that cannot be worked out is null, never zero.
export const YEAR_MS = 365 * 86400e3;
const MIN_T_MS = 15 * 60e3;                    // keeps the last minutes before expiry finite
const ROOT_2PI = Math.sqrt(2 * Math.PI);
export const isNum = v => typeof v === 'number' && Number.isFinite(v);
/** Adds a possibly missing value: null + null = null, null + 2 = 2. */
export const plus = (a, b) => (b == null ? a : (a ?? 0) + b);

export const pdf = x => Math.exp(-x * x / 2) / ROOT_2PI;
/** Normal distribution, Hart's rational approximation (about 15 digits). */
export function cdf(x) {
  const z = Math.abs(x); let c = 0;
  if (z <= 37) {
    const e = Math.exp(-z * z / 2);
    if (z < 7.07106781186547) {
      const a = ((((((3.52624965998911e-2 * z + 0.700383064443688) * z + 6.37396220353165) * z + 33.912866078383) * z + 112.079291497871) * z + 221.213596169931) * z + 220.206867912376);
      const b = (((((((8.83883476483184e-2 * z + 1.75566716318264) * z + 16.064177579207) * z + 86.7807322029461) * z + 296.564248779674) * z + 637.333633378831) * z + 793.826512519948) * z + 440.413735824752);
      c = e * a / b;
    } else c = e / (z + 1 / (z + 2 / (z + 3 / (z + 4 / (z + 0.65))))) / ROOT_2PI;
  }
  return x > 0 ? 1 - c : c;
}

export const years = (expiryMs, now) => Math.max(expiryMs - now, MIN_T_MS) / YEAR_MS;

/** vega: per volatility point. vanna: change of delta for a change of 1.00 in volatility. charm: change of delta in one day. */
export function greeks({ S, K, sigma, T, right }) {
  if (!(S > 0) || !(K > 0) || !(sigma > 0) || !(T > 0)) return null;
  const root = Math.sqrt(T), sd = sigma * root, d1 = Math.log(S / K) / sd + sd / 2, d2 = d1 - sd, f = pdf(d1);
  return { delta: right === 'P' ? cdf(d1) - 1 : cdf(d1), gamma: f / (S * sd), vega: S * f * root / 100, vanna: -f * d2 / sigma, charm: f * d2 / (2 * T) / 365 };
}
export function optionPrice({ S, K, sigma, T, right }) {
  const sd = sigma * Math.sqrt(T), d1 = Math.log(S / K) / sd + sd / 2, d2 = d1 - sd;
  return right === 'P' ? K * cdf(-d2) - S * cdf(-d1) : S * cdf(d1) - K * cdf(d2);
}
/** Volatility that gives this price; null when no volatility between 0.1% and 500% does. */
export function impliedVol({ price, S, K, T, right }) {
  if (!(price > 0) || !(S > 0) || !(K > 0) || !(T > 0)) return null;
  let lo = 0.001, hi = 5; const at = sigma => optionPrice({ S, K, sigma, T, right });
  if (price <= at(lo) || price >= at(hi)) return null;
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (at(mid) < price) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

/** Position-weighted exposures in dollars. gex and vex: for a 1% price move and 1 volatility point. charm: delta dollars in a day. */
export function exposure(position, g, S, multiplier) {
  const v = (x, k) => (x == null || position == null ? null : position * x * k * multiplier);
  return { gex: v(g?.gamma, S * S * 0.01), dex: v(g?.delta, S), vex: v(g?.vanna, S * 0.01), charm: v(g?.charm, S) };
}
/** Straight-line value at x between two known points; null outside them. */
export function between(points, x) {
  const p = points.filter(q => isNum(q[0]) && isNum(q[1])).sort((a, b) => a[0] - b[0]);
  if (p.length === 1 && p[0][0] === x) return p[0][1];
  for (let i = 1; i < p.length; i++) if (p[i - 1][0] <= x && x <= p[i][0]) { const [a, b] = [p[i - 1], p[i]]; return b[0] === a[0] ? a[1] : a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]); }
  return null;
}
