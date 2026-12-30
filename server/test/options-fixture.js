// Made-up option chains for tests and the demo page. No market data.
import { optionPrice, years } from '../src/options/maths.js';
export const NOW = Date.UTC(2026, 10, 4, 17, 0);                  // Wednesday, noon in New York

/** Volatility falls with strike, as index options usually show. */
export function syntheticChain({ now = NOW, spot = 25000, step = 250, wide = 14, days = [2, 9, 16, 44, 72], multiplier = 100, volume = 1, drop = {} } = {}) {
  const contracts = [];
  days.forEach((d, n) => {
    const day = new Date(now + d * 86400e3).toISOString().slice(0, 10), expiryMs = Date.parse(`${day}T21:00:00Z`), T = years(expiryMs, now);
    for (let i = -wide; i <= wide; i++) for (const right of ['C', 'P']) {
      const strike = spot + i * step, iv = 0.18 + 0.004 * n - 0.6 * (strike / spot - 1), price = optionPrice({ S: spot, K: strike, sigma: iv, T, right });
      const far = Math.abs(i - (right === 'C' ? 4 : -4)), oi = Math.max(5, Math.round(900 / (1 + far) * (strike % 1000 ? 1 : 2.5))), key = `${day}${right}${strike}`;
      contracts.push({ key, expiry: day, am: false, expiryMs, right, strike, bid: price > 0.5 ? +(price * 0.98).toFixed(2) : null, ask: +(price * 1.02 + 0.05).toFixed(2), last: +(price + 0.05).toFixed(2), lastMs: now - 60000, iv: +iv.toFixed(4), oi, vol: Math.round(oi * 0.4 * volume), delta: null, gamma: null, ...drop });
    }
  });
  return { asOf: now, spot, multiplier, contracts, prints: [] };
}
