// Deterministic synthetic NSE F&O cash-equity watchlist rows for the mock server.
// Matches the shape consumed by web/src/ui/watchlist.js and web/src/data/watchlist.js.

const STOCKS = [
  { underlying: 'RELIANCE', name: 'Reliance Industries', prevClose: 2945.5, ltp: 2968.25, dayVolume: 4821400, dayDelta: 142300, lastQuoteAgeMs: 1400 },
  { underlying: 'TCS', name: 'Tata Consultancy Services', prevClose: 4120.0, ltp: 4096.8, dayVolume: 1934200, dayDelta: -48600, lastQuoteAgeMs: 1800 },
  { underlying: 'HDFCBANK', name: 'HDFC Bank', prevClose: 1712.4, ltp: 1726.1, dayVolume: 6150800, dayDelta: 215400, lastQuoteAgeMs: 1200 },
  { underlying: 'INFY', name: 'Infosys', prevClose: 1848.75, ltp: 1842.3, dayVolume: 3276500, dayDelta: -31200, lastQuoteAgeMs: 2100 },
  { underlying: 'SBIN', name: 'State Bank of India', prevClose: 834.2, ltp: 845.65, dayVolume: 7490300, dayDelta: 308900, lastQuoteAgeMs: 1600 },
  { underlying: 'M&M', name: 'Mahindra & Mahindra', prevClose: 2890.0, ltp: 2918.45, dayVolume: 1582600, dayDelta: 64100, lastQuoteAgeMs: 2400 },
  { underlying: 'BAJAJ-AUTO', name: 'Bajaj Auto', prevClose: 9640.5, ltp: 9582.0, dayVolume: 412800, dayDelta: -18750, lastQuoteAgeMs: 2900 },
];

export const WATCHLIST_PRICES = Object.fromEntries(STOCKS.map(s => [s.underlying, s.ltp]));

export function watchlistRows(now = Date.now()) {
  return STOCKS.map(s => {
    const chg = +(s.ltp - s.prevClose).toFixed(2);
    const chgPct = +(((s.ltp - s.prevClose) / s.prevClose) * 100).toFixed(2);
    return {
      id: `EQ:${s.underlying}`,
      kind: 'EQ',
      underlying: s.underlying,
      name: s.name,
      exchange: 'NSE',
      tick: 0.05,
      decimals: 2,
      ltp: s.ltp,
      prevClose: s.prevClose,
      chg,
      chgPct,
      chgReference: 'broker_previous_session_close',
      dayVolume: s.dayVolume,
      dayDelta: s.dayDelta,
      flowCoverage: 'estimated',
      depthLevels: 5,
      lastQuoteAgeMs: s.lastQuoteAgeMs,
      ts: now,
    };
  });
}
