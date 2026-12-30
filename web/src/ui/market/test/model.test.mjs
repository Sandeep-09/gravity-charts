import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activeColumnsForSet,
  buildMarketUniverse,
  computeOverview,
  evaluateMeasureSupport,
  filterScreenerRows,
  normalizeSymbol,
  resolveMeasureValue,
} from '../model.js';

const approx = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `expected ${b} ± ${eps}, got ${a}`);

const FIXTURE_SYMBOLS = [
  {
    symbol: 'NQZ6', root: 'NQ', name: 'E-mini Nasdaq-100', exchange: 'CME',
    tick: 0.25, pointValue: 20, decimals: 2, lastPrice: 20200, prevClose: 20000, dayVolume: 50000, dayDelta: 1200,
  },
  {
    symbol: 'NIFTYZ6', root: 'NIFTY', name: 'Nifty 50 Futures', exchange: 'NSE', provider: 'Dhan', tz: 'Asia/Kolkata',
    kind: 'FUT', tick: 0.1, lotSize: 65, displayVolumeDivisor: 10, quantityUnit: 'units/10', decimals: 1,
    lastPrice: 24240, prevClose: 24000, dayVolume: 10000, dayDelta: 400, oi: 12000000, depthLevels: 200,
  },
  {
    symbol: 'NIFTY_SPOT', root: 'NIFTY_SPOT', name: 'Nifty 50 Index', exchange: 'NSE', provider: 'Dhan', tz: 'Asia/Kolkata',
    kind: 'INDEX', tick: 0.05, decimals: 2, lastPrice: 24120, prevClose: 24000, volumeAvailable: false, orderFlow: 'unavailable', depthLevels: 0,
  },
];

const FIXTURE_WATCHLIST = [
  {
    id: 'EQ:RELIANCE', kind: 'EQ', underlying: 'RELIANCE', name: 'Reliance Industries',
    ltp: 3000, prevClose: 2900, chgPct: null, dayVolume: 100000, dayDelta: 2500, depthLevels: 5, flowCoverage: 'estimated',
  },
  {
    id: 'EQ:TCS', kind: 'EQ', underlying: 'TCS', name: 'Tata Consultancy',
    ltp: 4000, prevClose: 4100, chgPct: -2.4390243902439024, chgReference: 'broker_previous_session_close',
    dayVolume: 50000, dayDelta: -900, depthLevels: 5, flowCoverage: 'estimated',
  },
  {
    id: 'EQ:FLAT', kind: 'EQ', underlying: 'FLAT', name: 'Flat Corp',
    ltp: 100, prevClose: 100, chgPct: 0, dayVolume: 1000, dayDelta: 0,
  },
  {
    id: 'EQ:PENDING', kind: 'EQ', underlying: 'PENDING', name: 'Pending Quote Ltd',
    ltp: null, prevClose: 500, chgPct: null, dayVolume: null, dayDelta: null,
  },
  // Stock FUT:* duplicate row must be excluded by buildMarketUniverse (watchlist.js convention).
  { id: 'FUT:RELIANCE', kind: 'FUT', underlying: 'RELIANCE', name: 'Reliance Stock Future', ltp: 3010, dayVolume: 50 },
];

test('normalizeSymbol classifies CME exact, NSE estimate, and Index price-only accurately', () => {
  const nq = normalizeSymbol(FIXTURE_SYMBOLS[0]);
  assert.equal(nq.flowMode, 'exact');
  assert.equal(nq.flowEstimate, false);
  assert.equal(nq.isIndex, false);
  approx(nq.chgPct, 1.0, 1e-9);
  // Est. notional = 20200 * 50000 * 20 = 20,200,000,000 (estimate)
  assert.equal(nq.estValue, 20200 * 50000 * 20);
  assert.equal(nq.estValueIsEstimate, true);

  const nifty = normalizeSymbol(FIXTURE_SYMBOLS[1]);
  assert.equal(nifty.flowMode, 'estimate');
  assert.equal(nifty.flowEstimate, true);
  assert.equal(nifty.depthLevels, 200);
  approx(nifty.chgPct, 1.0, 1e-9);
  // Nifty scaled volume has displayVolumeDivisor = 10 -> actual units = 10000 * 10 = 100000 -> notional = 24240 * 100000
  assert.equal(nifty.estValue, 24240 * 10000 * 10);
  assert.equal(nifty.estValueIsEstimate, true);

  const spot = normalizeSymbol(FIXTURE_SYMBOLS[2]);
  assert.equal(spot.isIndex, true);
  assert.equal(spot.volumeAvailable, false);
  assert.equal(spot.dayVolume, null);
  assert.equal(spot.estValue, null);
  assert.equal(spot.dayDelta, null);
  assert.equal(spot.oi, null);
  assert.equal(spot.flowLabel, 'Price only');
  approx(spot.chgPct, 0.5, 1e-9);

  const tcs = normalizeSymbol(null, FIXTURE_WATCHLIST[1]);
  assert.equal(tcs.changeIsEstimate, true);
  assert.equal(tcs.estValue, 4000 * 50000);
  assert.equal(tcs.estValueIsEstimate, true);

  // Exact turnover passed in must NOT be marked estimate.
  const exactTurnover = normalizeSymbol(null, { ...FIXTURE_WATCHLIST[0], turnover: 299500000 });
  assert.equal(exactTurnover.estValue, 299500000);
  assert.equal(exactTurnover.estValueIsEstimate, false);
});

test('buildMarketUniverse merges symbols + watchlist, skips FUT:* stock aliases, and never invents sectors', () => {
  const ungrouped = buildMarketUniverse({ symbols: FIXTURE_SYMBOLS, watchlist: FIXTURE_WATCHLIST, pins: ['EQ:RELIANCE'] });
  assert.equal(ungrouped.length, 7);
  assert.equal(ungrouped.some(x => x.id === 'FUT:RELIANCE'), false);
  assert.equal(ungrouped.every(x => x.sector === null), true);
  assert.equal(ungrouped.find(x => x.id === 'EQ:RELIANCE').pinned, true);

  const sectorMap = new Map([['EQ:RELIANCE', 'Energy'], ['TCS', 'IT']]);
  const withSectors = buildMarketUniverse({ symbols: FIXTURE_SYMBOLS, watchlist: FIXTURE_WATCHLIST, sectorMap });
  assert.equal(withSectors.find(x => x.id === 'EQ:RELIANCE').sector, 'Energy');
  assert.equal(withSectors.find(x => x.id === 'EQ:TCS').sector, 'IT');
  assert.equal(withSectors.find(x => x.id === 'NQ').sector, null);
});

test('measure extraction & support disables volume/value/delta for index-only universe and labels estimates', () => {
  const spot = normalizeSymbol(FIXTURE_SYMBOLS[2]);
  assert.equal(resolveMeasureValue(spot, 'volume').value, null);
  assert.match(resolveMeasureValue(spot, 'volume').reason, /price only/i);
  approx(resolveMeasureValue(spot, 'absChange').value, 0.5, 1e-9);
  assert.equal(resolveMeasureValue(spot, 'equal').value, 1);

  const support = Object.fromEntries(evaluateMeasureSupport([spot]).map(m => [m.id, m]));
  assert.equal(support.volume.supported, false);
  assert.equal(support.estValue.supported, false);
  assert.equal(support.absDelta.supported, false);
  assert.equal(support.absChange.supported, true);
  assert.equal(support.equal.supported, true);

  const rel = normalizeSymbol(null, FIXTURE_WATCHLIST[0]);
  assert.equal(resolveMeasureValue(rel, 'absDelta').estimate, true);
  assert.equal(resolveMeasureValue(rel, 'estValue').estimate, true);
});

test('overview computes exact breadth, median, average and most active / gainers / losers rankings', () => {
  const universe = buildMarketUniverse({ symbols: FIXTURE_SYMBOLS, watchlist: FIXTURE_WATCHLIST });
  const ov = computeOverview(universe, { periodId: 'session', limit: 10, activityBy: 'volume' });

  // Changes present:
  // RELIANCE: +100/2900*100 = +3.44827586%
  // NQ: +1.0%
  // NIFTY: +1.0%
  // NIFTY_SPOT: +0.5%
  // FLAT: 0.0%
  // TCS: -2.43902439%
  // PENDING: null
  assert.equal(ov.breadth.total, 7);
  assert.equal(ov.breadth.advancers, 4);
  assert.equal(ov.breadth.decliners, 1);
  assert.equal(ov.breadth.unchanged, 1);
  assert.equal(ov.breadth.noChange, 1);
  assert.equal(ov.breadth.eqCount, 4);
  assert.equal(ov.breadth.futCount, 2);
  assert.equal(ov.breadth.idxCount, 1);

  // Sorted 6 values: [-2.43902439, 0, 0.5, 1.0, 1.0, 3.44827586]
  // Median = (0.5 + 1.0) / 2 = 0.75
  approx(ov.breadth.medianPct, 0.75, 1e-9);
  approx(ov.breadth.avgPct, (-100 / 41 + 0 + 0.5 + 1 + 1 + 100 / 29) / 6, 1e-9);

  // Most active by volume: RELIANCE (100k), NQ (50k), TCS (50k), NIFTY (10k), FLAT (1k) — tie NQ before TCS alphabetically
  assert.deepEqual(ov.mostActive.map(e => e.item.id), ['EQ:RELIANCE', 'NQ', 'EQ:TCS', 'NIFTY', 'EQ:FLAT']);
  // NIFTY_SPOT (price only) + PENDING (null volume) = 2 omitted
  assert.equal(ov.omittedFromActive, 2);

  // Gainers descending: RELIANCE (+3.45%), NIFTY (+1%), NQ (+1%), NIFTY_SPOT (+0.5%)
  assert.deepEqual(ov.gainers.map(e => e.item.id), ['EQ:RELIANCE', 'NIFTY', 'NQ', 'NIFTY_SPOT']);
  // Losers ascending: TCS (-2.44%)
  assert.deepEqual(ov.losers.map(e => e.item.id), ['EQ:TCS']);

  // Most active by estValue: NQ (20.2B), NIFTY (2.424B), RELIANCE (300M), TCS (200M), FLAT (100K)
  const ovVal = computeOverview(universe, { periodId: 'session', limit: 10, activityBy: 'estValue' });
  assert.deepEqual(ovVal.mostActive.map(e => e.item.id), ['NQ', 'NIFTY', 'EQ:RELIANCE', 'EQ:TCS', 'EQ:FLAT']);
});

test('screener filters by search, kind, exchange, mover, sector, numeric ranges and sorts nulls last', () => {
  const sectorMap = { 'EQ:RELIANCE': 'Energy', 'EQ:TCS': 'IT' };
  const universe = buildMarketUniverse({ symbols: FIXTURE_SYMBOLS, watchlist: FIXTURE_WATCHLIST, sectorMap, pins: ['EQ:TCS'] });

  assert.deepEqual(filterScreenerRows(universe, { search: 'consultancy' }).map(r => r.item.id), ['EQ:TCS']);
  assert.deepEqual(filterScreenerRows(universe, { kind: 'INDEX' }).map(r => r.item.id), ['NIFTY_SPOT']);
  assert.deepEqual(filterScreenerRows(universe, { exchange: 'CME' }).map(r => r.item.id), ['NQ']);
  assert.deepEqual(filterScreenerRows(universe, { mover: 'PINNED' }).map(r => r.item.id), ['EQ:TCS']);
  assert.deepEqual(filterScreenerRows(universe, { mover: 'LOSERS' }).map(r => r.item.id), ['EQ:TCS']);
  assert.deepEqual(filterScreenerRows(universe, { mover: 'FLAT' }).map(r => r.item.id), ['EQ:FLAT']);
  assert.deepEqual(filterScreenerRows(universe, { sector: 'Energy' }, { hasSectors: true }).map(r => r.item.id), ['EQ:RELIANCE']);
  assert.deepEqual(filterScreenerRows(universe, { minChg: '1', maxChg: '2' }).map(r => r.item.id), ['NQ', 'NIFTY']);
  assert.deepEqual(filterScreenerRows(universe, { minVol: '60000' }).map(r => r.item.id), ['EQ:RELIANCE']);
  assert.deepEqual(filterScreenerRows(universe, { minPrice: '2000', maxPrice: '5000' }).map(r => r.item.id), ['EQ:RELIANCE', 'EQ:TCS']);

  // Sorting ascending by last keeps PENDING (null) strictly LAST!
  const ascPx = filterScreenerRows(universe, { sort: 'last', direction: 1 });
  assert.equal(ascPx[0].item.id, 'EQ:FLAT');
  assert.equal(ascPx[ascPx.length - 1].item.id, 'EQ:PENDING');

  // Column sets add 'sector' to overview ONLY when a sector map is supplied
  assert.equal(activeColumnsForSet('overview', false).includes('sector'), false);
  assert.equal(activeColumnsForSet('overview', true).includes('sector'), true);
});
