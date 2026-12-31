import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_LIST_ALL,
  BUILTIN_LIST_FNO,
  assignSymbolSection,
  createList,
  createSection,
  defaultWatchlistState,
  getSectionBucket,
  setFlag,
  setNote,
  toggleGroupCollapsed,
  togglePin,
} from '../watchlist/state.js';
import {
  buildCatalog,
  buildVirtualLayout,
  buildWatchlistView,
  computeWatchlistSummary,
  extractFacets,
  filterWatchlistRows,
  groupWatchlistRows,
  normalizeCatalogRow,
  quickAccessRows,
  sortWatchlistRows,
  visibleVirtualRange,
} from '../watchlist/query.js';

const SAMPLE_SYMBOLS = [
  { root: 'NQ', symbol: 'NQZ6', name: 'E-mini Nasdaq-100', exchange: 'CME', tick: 0.25, pointValue: 20, decimals: 2, lastPrice: 20200, prevClose: 20000, dayVolume: 500000 },
  { root: 'GC', symbol: 'GCZ6', name: 'Gold', exchange: 'COMEX', tick: 0.1, pointValue: 100, decimals: 1, lastPrice: 2970, prevClose: 3000, dayVolume: 180000 },
  { root: 'NIFTY', symbol: 'NIFTYV6', name: 'Nifty 50 Futures', exchange: 'NSE', provider: 'Dhan', kind: 'FUT', tick: 0.1, lotSize: 75, quantityUnit: 'lots', decimals: 2, lastPrice: 24240, prevClose: 24000, dayVolume: 12000, oi: 95000 },
  { root: 'NIFTY_SPOT', symbol: 'NIFTY_SPOT', name: 'Nifty 50 Index', exchange: 'NSE', provider: 'Dhan', kind: 'INDEX', volumeAvailable: false, tick: 0.05, decimals: 2, lastPrice: 24100, prevClose: 24100, dayVolume: 99999 },
  { id: 'EQ:RELIANCE', root: 'EQ:RELIANCE', underlying: 'RELIANCE', name: 'Reliance Industries', exchange: 'NSE', provider: 'Dhan', kind: 'EQ', sector: 'Energy', decimals: 2, tick: 0.05 },
  { id: 'EQ:TCS', root: 'EQ:TCS', underlying: 'TCS', name: 'Tata Consultancy', exchange: 'NSE', provider: 'Dhan', kind: 'EQ', sector: 'IT', decimals: 2, tick: 0.05 },
  { id: 'EQ:SBIN', root: 'EQ:SBIN', underlying: 'SBIN', name: 'State Bank of India', exchange: 'NSE', provider: 'Dhan', kind: 'EQ', sector: null, decimals: 2, tick: 0.05 },
  { id: 'FUT:SBIN', root: 'FUT:SBIN', underlying: 'SBIN', name: 'Stale Stock Future Alias', exchange: 'NSE', provider: 'Dhan', kind: 'FUT' },
];

const SAMPLE_WATCH = new Map([
  ['EQ:RELIANCE', { id: 'EQ:RELIANCE', kind: 'EQ', underlying: 'RELIANCE', ltp: 1320, prevClose: 1300, chgPct: 1.53846153846, dayVolume: 4000000, dayDelta: 250000, flowCoverage: 'estimated', depthLevels: 5 }],
  ['EQ:TCS', { id: 'EQ:TCS', kind: 'EQ', underlying: 'TCS', ltp: 3920, prevClose: 4000, chgPct: -2.0, dayVolume: 1500000, dayDelta: -100000, flowCoverage: 'estimated', depthLevels: 5 }],
  ['EQ:SBIN', { id: 'EQ:SBIN', kind: 'EQ', underlying: 'SBIN', ltp: null, prevClose: 800, chgPct: null, dayVolume: null, dayDelta: null }],
]);

test('catalog normalization derives exact change, strips FUT:* stock aliases, and enforces price-only index', () => {
  const catalog = buildCatalog(SAMPLE_SYMBOLS, SAMPLE_WATCH);
  assert.equal(catalog.length, 7); // FUT:SBIN excluded
  assert.equal(catalog.some(r => r.id === 'FUT:SBIN'), false);

  const nq = catalog.find(r => r.id === 'NQ');
  // Hand-worked: (20200 - 20000) / 20000 * 100 = +1.00%
  assert.equal(nq.chg, 200);
  assert.equal(nq.chgPct, 1);
  assert.equal(nq.assetType, 'Futures');
  assert.equal(nq.quantityUnit, 'contracts');
  assert.equal(nq.flowCoverage, 'exact');

  const gc = catalog.find(r => r.id === 'GC');
  // Hand-worked: (2970 - 3000) / 3000 * 100 = -1.00%
  assert.equal(gc.chg, -30);
  assert.equal(gc.chgPct, -1);

  const spot = catalog.find(r => r.id === 'NIFTY_SPOT');
  assert.equal(spot.assetType, 'Index');
  assert.equal(spot.volumeAvailable, false);
  assert.equal(spot.dayVolume, null); // even though raw meta had 99999, index is price-only!
  assert.equal(spot.quantityUnit, null);
  assert.equal(spot.chgPct, 0);

  // Passive state lastPrice wins over stale meta.lastPrice without adding subscriptions.
  const withState = normalizeCatalogRow(SAMPLE_SYMBOLS[0], null, { lastPrice: 20400, lastTs: 123456 });
  assert.equal(withState.ltp, 20400);
  assert.equal(withState.chg, 400);
  assert.equal(withState.chgPct, 2);
});

test('filtering supports search (including notes & sectors), quick filters and facet filters', () => {
  const catalog = buildCatalog(SAMPLE_SYMBOLS, SAMPLE_WATCH);
  const ctx = {
    pins: ['EQ:RELIANCE', 'NQ'],
    flags: { 'EQ:TCS': 'red', NQ: 'green' },
    notes: { GC: 'Watch CPI spike', 'EQ:RELIANCE': 'Energy leader' },
  };

  assert.deepEqual(filterWatchlistRows(catalog, { search: 'cpi' }, ctx).map(r => r.id), ['GC']);
  assert.deepEqual(filterWatchlistRows(catalog, { search: 'energy' }, ctx).map(r => r.id), ['EQ:RELIANCE']);
  assert.deepEqual(filterWatchlistRows(catalog, { filter: 'Pinned' }, ctx).map(r => r.id), ['NQ', 'EQ:RELIANCE']);
  assert.deepEqual(filterWatchlistRows(catalog, { filter: 'Flagged' }, ctx).map(r => r.id), ['NQ', 'EQ:TCS']);
  assert.deepEqual(filterWatchlistRows(catalog, { filter: 'Flagged', flagFilter: 'red' }, ctx).map(r => r.id), ['EQ:TCS']);
  assert.deepEqual(filterWatchlistRows(catalog, { filter: 'Notes' }, ctx).map(r => r.id), ['GC', 'EQ:RELIANCE']);
  assert.deepEqual(filterWatchlistRows(catalog, { filter: 'Gainers' }, ctx).map(r => r.id), ['NQ', 'NIFTY', 'EQ:RELIANCE']);
  assert.deepEqual(filterWatchlistRows(catalog, { filter: 'Losers' }, ctx).map(r => r.id), ['GC', 'EQ:TCS']);
  assert.deepEqual(filterWatchlistRows(catalog, { assetFilter: 'INDEX' }, ctx).map(r => r.id), ['NIFTY_SPOT']);
  assert.deepEqual(filterWatchlistRows(catalog, { venueFilter: 'COMEX' }, ctx).map(r => r.id), ['GC']);
  assert.deepEqual(filterWatchlistRows(catalog, { sectorFilter: 'IT' }, ctx).map(r => r.id), ['EQ:TCS']);
  assert.equal(filterWatchlistRows(catalog, { sectorFilter: '__none__' }, ctx).length, 5);
});

test('sorting keeps nulls last in both directions and orders flags & manual custom lists accurately', () => {
  const catalog = buildCatalog(SAMPLE_SYMBOLS, SAMPLE_WATCH);
  const ctx = {
    pins: ['EQ:TCS'],
    flags: { GC: 'purple', 'EQ:RELIANCE': 'red', NQ: 'green' },
    notes: { GC: 'Beta', NQ: 'Alpha' },
  };

  // Sort chgPct descending: RELIANCE (+1.54%), NQ (+1%), NIFTY (+1%), NIFTY_SPOT (0%), GC (-1%), TCS (-2%), SBIN (null last!)
  const descChg = sortWatchlistRows(catalog, { sort: 'chgPct', direction: -1 }, ctx).map(r => r.id);
  assert.equal(descChg[0], 'EQ:RELIANCE');
  assert.equal(descChg[descChg.length - 1], 'EQ:SBIN');

  // Sort chgPct ascending: TCS (-2%) first, SBIN (null) STILL last!
  const ascChg = sortWatchlistRows(catalog, { sort: 'chgPct', direction: 1 }, ctx).map(r => r.id);
  assert.equal(ascChg[0], 'EQ:TCS');
  assert.equal(ascChg[ascChg.length - 1], 'EQ:SBIN');

  // Sort flag descending (defaultDir = -1): red -> green -> purple, then unflagged alphabetically.
  const flagDesc = sortWatchlistRows(catalog, { sort: 'flag', direction: -1 }, ctx).map(r => r.id);
  assert.deepEqual(flagDesc.slice(0, 3), ['EQ:RELIANCE', 'NQ', 'GC']);

  // Sort flag ascending: purple -> green -> red, unflagged STILL last.
  const flagAsc = sortWatchlistRows(catalog, { sort: 'flag', direction: 1 }, ctx).map(r => r.id);
  assert.deepEqual(flagAsc.slice(0, 3), ['GC', 'NQ', 'EQ:RELIANCE']);

  // Manual order preserves custom list order.
  const manual = sortWatchlistRows(catalog.slice(0, 3), { sort: 'manual', direction: 1 }, { manualOrder: ['NIFTY', 'GC', 'NQ'] });
  assert.deepEqual(manual.map(r => r.id), ['NIFTY', 'GC', 'NQ']);
});

test('grouping works for section, asset type, venue and sector (when known)', () => {
  const catalog = buildCatalog(SAMPLE_SYMBOLS, SAMPLE_WATCH);

  const byAsset = groupWatchlistRows(catalog, { groupBy: 'assetType' });
  assert.deepEqual(byAsset.map(g => g.label), ['Cash equity', 'Futures', 'Index']);
  assert.equal(byAsset[0].count, 3);
  assert.equal(byAsset[1].count, 3);
  assert.equal(byAsset[2].count, 1);

  const byVenue = groupWatchlistRows(catalog, { groupBy: 'venue' });
  assert.deepEqual(byVenue.map(g => g.label), ['CME', 'COMEX', 'NSE']);

  const bySector = groupWatchlistRows(catalog, { groupBy: 'sector' });
  assert.deepEqual(bySector.map(g => g.label), ['Energy', 'IT', 'Unspecified sector']);
  assert.equal(bySector[2].count, 5);

  // Facets report hasSectorData = false when no rows have sector metadata.
  const cmeOnly = catalog.filter(r => r.exchange !== 'NSE');
  assert.equal(extractFacets(cmeOnly).hasSectorData, false);
  assert.equal(extractFacets(catalog).hasSectorData, true);

  // Section grouping puts custom sections in order and hides empty sections when filtering.
  let s = defaultWatchlistState();
  s = createSection(s, BUILTIN_LIST_ALL, 'Leaders');
  s = createSection(s, BUILTIN_LIST_ALL, 'EmptyBucket');
  const [sec1] = getSectionBucket(s, BUILTIN_LIST_ALL).sections;
  s = assignSymbolSection(s, BUILTIN_LIST_ALL, 'NQ', sec1.id);
  const bucket = getSectionBucket(s, BUILTIN_LIST_ALL);

  const gAll = groupWatchlistRows(catalog, { groupBy: 'section', listId: BUILTIN_LIST_ALL, sections: bucket.sections, sectionOf: bucket.sectionOf, showEmptySections: true });
  assert.deepEqual(gAll.map(g => g.label), ['Leaders', 'EmptyBucket', 'Unsectioned']);
  assert.equal(gAll[0].count, 1);
  assert.equal(gAll[1].count, 0);
  assert.equal(gAll[2].count, 6);

  const gFiltered = groupWatchlistRows(catalog, { groupBy: 'section', listId: BUILTIN_LIST_ALL, sections: bucket.sections, sectionOf: bucket.sectionOf, showEmptySections: false });
  assert.deepEqual(gFiltered.map(g => g.label), ['Leaders', 'Unsectioned']);
});

test('hand-worked summary math: empty, single, even/odd median, breadth, single vs mixed volume units', () => {
  // 1. Empty list
  const empty = computeWatchlistSummary([]);
  assert.equal(empty.count, 0);
  assert.equal(empty.avgChgPct, null);
  assert.equal(empty.medianChgPct, null);
  assert.equal(empty.totalVolume, null);
  assert.equal(empty.topGainer, null);
  assert.equal(empty.topLoser, null);

  // 2. Single-unit equities (5 rows, 1 missing chgPct -> 4 finite values: -2, 0, +1, +5)
  // Hand-worked:
  //   mean = (-2 + 0 + 1 + 5) / 4 = 4 / 4 = +1.0
  //   sorted = [-2, 0, 1, 5] -> even count median = (0 + 1) / 2 = 0.5
  //   advancers = 2 (+1, +5), decliners = 1 (-2), unchanged = 1 (0), missingChange = 1
  //   totalVolume = 100 + 250 + 50 + 600 = 1000 shares
  //   totalDelta = 40 - 15 + 0 + 125 = 150 shares
  const eqRows = [
    { id: 'EQ:A', underlying: 'A', chgPct: 5, dayVolume: 100, dayDelta: 40, quantityUnit: 'shares' },
    { id: 'EQ:B', underlying: 'B', chgPct: -2, dayVolume: 250, dayDelta: -15, quantityUnit: 'shares' },
    { id: 'EQ:C', underlying: 'C', chgPct: 0, dayVolume: 50, dayDelta: 0, quantityUnit: 'shares' },
    { id: 'EQ:D', underlying: 'D', chgPct: 1, dayVolume: 600, dayDelta: 125, quantityUnit: 'shares' },
    { id: 'EQ:E', underlying: 'E', chgPct: null, dayVolume: null, dayDelta: null, quantityUnit: 'shares' },
  ];
  const sumEq = computeWatchlistSummary(eqRows, {
    pins: ['EQ:A', 'EQ:D'],
    flags: { 'EQ:A': 'green' },
    notes: { 'EQ:B': 'Watch support' },
  });
  assert.equal(sumEq.count, 5);
  assert.equal(sumEq.pinnedCount, 2);
  assert.equal(sumEq.flaggedCount, 1);
  assert.equal(sumEq.notedCount, 1);
  assert.equal(sumEq.advancers, 2);
  assert.equal(sumEq.decliners, 1);
  assert.equal(sumEq.unchanged, 1);
  assert.equal(sumEq.missingChange, 1);
  assert.equal(sumEq.avgChgPct, 1);
  assert.equal(sumEq.medianChgPct, 0.5);
  assert.deepEqual(sumEq.topGainer, { id: 'EQ:A', underlying: 'A', chgPct: 5 });
  assert.deepEqual(sumEq.topLoser, { id: 'EQ:B', underlying: 'B', chgPct: -2 });
  assert.equal(sumEq.totalVolume, 1000);
  assert.equal(sumEq.volumeUnit, 'shares');
  assert.equal(sumEq.totalDelta, 150);
  assert.equal(sumEq.deltaUnit, 'shares');

  // 3. Odd count median: [-4, 1.5, 8.5] -> median = 1.5, mean = 6 / 3 = 2.0
  const oddSum = computeWatchlistSummary([
    { id: 'NQ', underlying: 'NQ', chgPct: 8.5, dayVolume: 300, quantityUnit: 'contracts' },
    { id: 'GC', underlying: 'GC', chgPct: -4, dayVolume: 200, quantityUnit: 'contracts' },
    { id: 'ES', underlying: 'ES', chgPct: 1.5, dayVolume: 500, quantityUnit: 'contracts' },
  ]);
  assert.equal(oddSum.avgChgPct, 2);
  assert.equal(oddSum.medianChgPct, 1.5);
  assert.equal(oddSum.totalVolume, 1000);
  assert.equal(oddSum.volumeUnit, 'contracts');

  // 4. Mixed units (contracts + shares + lots + price-only index): never sum incompatible units!
  const catalog = buildCatalog(SAMPLE_SYMBOLS, SAMPLE_WATCH);
  const mixed = computeWatchlistSummary(catalog);
  assert.equal(mixed.totalVolume, null);
  assert.equal(mixed.volumeUnit, 'mixed');
  assert.deepEqual(mixed.volumeByUnit, {
    contracts: 680000, // 500000 NQ + 180000 GC
    lots: 12000,       // NIFTY
    shares: 5500000,   // 4000000 RELIANCE + 1500000 TCS
  });
  assert.equal(mixed.totalOi, 95000);
  assert.equal(mixed.oiUnit, 'lots');
});

test('virtualized layout and visible range stay exact and bounded across 260 grouped rows', () => {
  const rows = [];
  const sectors = ['Banks', 'IT', 'Energy', 'Auto', 'Pharma'];
  for (let i = 0; i < 260; i++) {
    rows.push({
      id: `EQ:SYM${String(i).padStart(3, '0')}`,
      underlying: `SYM${String(i).padStart(3, '0')}`,
      name: `Company ${i}`,
      kind: 'EQ',
      assetType: 'Cash equity',
      exchange: 'NSE',
      sector: sectors[i % sectors.length],
      ltp: 100 + i,
      chgPct: (i % 7) - 3,
      dayVolume: 1000 * (i + 1),
      quantityUnit: 'shares',
      volumeAvailable: true,
    });
  }

  // 5 sector groups * 52 rows each.
  // Hand-worked height: 5 * 28 (group headers) + 260 * 40 (rows) = 140 + 10400 = 10540 px.
  const groups = groupWatchlistRows(rows, { groupBy: 'sector' });
  const layout = buildVirtualLayout(groups, { grouped: true, rowHeight: 40, groupHeight: 28 });
  assert.equal(layout.items.length, 265);
  assert.equal(layout.totalHeight, 10540);
  assert.equal(layout.offsets[0], 0);
  assert.equal(layout.offsets[1], 28); // first row right after first group header
  assert.equal(layout.offsets[53], 28 + 52 * 40); // second group header = 2108

  // Viewport 400px at scrollTop = 2108 (start of second group), overscan 4:
  // Visible items cover [2108, 2508): item 53 (28px -> 2136) + 10 rows (2136..2536, items 54..63) -> end before overscan = 64.
  const range = visibleVirtualRange(layout, 2108, 400, 4);
  assert.equal(range.start, 49); // 53 - 4
  assert.equal(range.end, 68);   // 64 + 4
  assert.equal(range.topOffset, layout.offsets[49]);
  assert.ok(range.end - range.start <= 25); // bounded DOM window regardless of 260 rows!

  // Collapsing the first group removes its 52 rows from totalHeight: 10540 - 52*40 = 8460 px.
  let s = defaultWatchlistState();
  s = { ...s, controls: { ...s.controls, groupBy: 'sector' } };
  s = toggleGroupCollapsed(s, BUILTIN_LIST_ALL, 'sector', 'Auto');
  const view = buildWatchlistView(rows, s, { rowHeight: 40, groupHeight: 28 });
  assert.equal(view.layout.totalHeight, 8460);
  assert.equal(view.summary.count, 260); // summary still covers all filtered rows even when collapsed!
});

test('quickAccessRows switches cleanly between pinned and flagged modes', () => {
  const catalog = buildCatalog(SAMPLE_SYMBOLS, SAMPLE_WATCH);
  let s = defaultWatchlistState();
  s = togglePin(s, 'NQ');
  s = togglePin(s, 'EQ:RELIANCE');
  s = setFlag(s, 'EQ:TCS', 'red');
  s = setFlag(s, 'GC', 'blue');

  assert.deepEqual(quickAccessRows(catalog, s).map(x => x.row.id), ['NQ', 'EQ:RELIANCE']);
  s = { ...s, quickBarMode: 'flagged' };
  assert.deepEqual(quickAccessRows(catalog, s).map(x => x.row.id), ['EQ:TCS', 'GC']);
});

test('custom list retains unavailable symbols as placeholders and F&O list scopes to EQ only', () => {
  const catalog = buildCatalog(SAMPLE_SYMBOLS, SAMPLE_WATCH);
  let s = defaultWatchlistState();
  s = { ...s, activeListId: BUILTIN_LIST_FNO };
  const fnoView = buildWatchlistView(catalog, s);
  assert.deepEqual(fnoView.filteredRows.map(r => r.id).sort(), ['EQ:RELIANCE', 'EQ:SBIN', 'EQ:TCS']);

  s = createList(s, 'Archive', { symbols: ['EQ:RELIANCE', 'EQ:OFFLINE_CORP'] });
  const customView = buildWatchlistView(catalog, s);
  assert.equal(customView.totalInList, 2);
  const offline = customView.filteredRows.find(r => r.id === 'EQ:OFFLINE_CORP');
  assert.equal(offline.unavailable, true);
  assert.equal(offline.ltp, null);
});
