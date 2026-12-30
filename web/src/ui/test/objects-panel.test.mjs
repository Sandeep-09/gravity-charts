import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ObjectsPanel,
  buildObjectsModel,
  filterObjectsModel,
  formatAge,
  renderObjectsBodyHTML,
} from '../objects-panel.js';

const NOW = Date.parse('2026-10-26T10:30:00+05:30'); // Mon 05:00 UTC (NSE open, CME Globex open)
const MONO = 50000;

function sampleFixture({ monoNow = MONO, now = NOW } = {}) {
  const metas = new Map([
    ['NQ', { root: 'NQ', symbol: 'NQZ6', name: 'E-mini Nasdaq-100', exchange: 'CME', decimals: 2, lastPrice: 21500.25, prevClose: 21400, lastTs: now - 2000 }],
    ['NIFTY', { root: 'NIFTY', symbol: 'NIFTYV6', name: 'Nifty 50 Futures', exchange: 'NSE', provider: 'Dhan', kind: 'FUT', decimals: 2, lastPrice: 24500.5, prevClose: 24600, lastTs: now - 4000 }],
    ['NIFTY_SPOT', { root: 'NIFTY_SPOT', symbol: 'NIFTY_SPOT', name: 'Nifty 50 Index', exchange: 'NSE', provider: 'Dhan', kind: 'INDEX', volumeAvailable: false, decimals: 2, lastPrice: 24480.1, prevClose: 24500 }],
  ]);

  const hub = {
    feed: { state: 'open', lastMsgAt: monoNow - 350 },
    latency: 42,
    statusReceivedAt: MONO,
    status: {
      serverTime: NOW,
      dhan: {
        auth: 'valid',
        market: { date: '2026-10-26', open: true, holiday: false },
        sockets: [{ kind: 'quote', state: 'open' }],
      },
      symbols: [
        { root: 'NQ', symbol: 'NQZ6', lastEventAgeMs: 250, tradesToday: 12000, bookLevels: 400, probeDroppedCallbacks: 0, errors: [] },
        { root: 'NIFTY', symbol: 'NIFTYV6', lastEventAgeMs: 500, lastDepthAgeMs: 400, depthLevels: 200 },
      ],
    },
    meta: r => metas.get(r),
    states: new Map([
      ['NQ', { meta: metas.get('NQ'), lastPrice: 21500.25, lastTs: now - 2000 }],
      ['NIFTY', { meta: metas.get('NIFTY'), lastPrice: 24500.5, lastTs: now - 4000 }],
    ]),
    watchlist: new Map(),
    watchReceivedAt: new Map(),
  };

  const drawItems = [
    { id: 1, type: 'trend', name: 'Asia High', hidden: false, locked: false, pts: [] },
    { id: 2, type: 'rect', name: 'Demand Zone', hidden: false, locked: true, pts: [] },
    { id: 3, type: 'hline', name: '5m Only Level', hidden: false, locked: false, tfs: [60], pts: [] },
  ];

  const indsList = [
    { uid: 10, id: 'vwap', def: { title: 'Session VWAP', group: 'Volume', position: 'overlay' }, visible: true, result: { plots: [{ values: [21480] }] } },
    { uid: 11, id: 'iceberg', def: { title: 'Iceberg Tracker', group: 'Order Flow', position: 'overlay', needs: ['orders'] }, visible: true, result: null },
    { uid: 12, id: 'rsi', def: { title: 'RSI', group: 'Momentum', position: 'pane' }, visible: true, error: 'NaN input' },
    { uid: 13, id: 'ema', def: { title: 'EMA 200', group: 'Trend', position: 'overlay' }, visible: false, result: null },
  ];

  const statusByUid = {
    10: { kind: 'note', text: 'Anchored 18:00 ET', detail: '', blocking: false },
    11: { kind: 'needs-orders', text: 'Needs order-by-order data', detail: 'This symbol has no feed of individual orders.', blocking: true },
    12: { kind: 'error', text: 'Could not be calculated', detail: 'NaN input', blocking: true },
    13: { kind: 'hidden', text: 'Hidden', detail: '', blocking: true },
  };

  const ch1 = {
    s: { root: 'NQ', tf: 300, svp: true, studyHidden: {} },
    sym: { root: 'NQ', meta: metas.get('NQ'), lastPrice: 21500.25, lastTs: now - 2000, hub },
    decimals: 2,
    activeStudies: () => ['svp'],
    studyStatus: () => null,
    inds: { list: indsList, status: ind => statusByUid[ind.uid] ?? null },
    drawings: {
      items: drawItems,
      sel: drawItems[0],
      label: item => item.name || item.type,
      iconForType: () => 'trending-up',
    },
  };
  const ch2 = {
    s: { root: 'NIFTY_SPOT', tf: 60 },
    sym: { root: 'NIFTY_SPOT', meta: metas.get('NIFTY_SPOT'), lastPrice: 24480.1, hub },
    decimals: 2,
    inds: { list: [] },
    drawings: { items: [], sel: null, label: x => x.type, iconForType: () => 'square' },
  };

  return { charts: [ch1, ch2], activeChart: ch1, hub, now, monoNow };
}

test('formatAge produces exact monotonic strings across ms, seconds, minutes, hours, and days', () => {
  assert.equal(formatAge(null), '—');
  assert.equal(formatAge(NaN), '—');
  assert.equal(formatAge(-10), '—');
  assert.equal(formatAge(0), '0ms');
  assert.equal(formatAge(450), '450ms');
  assert.equal(formatAge(999), '999ms');
  assert.equal(formatAge(1000), '1s');
  assert.equal(formatAge(59999), '59s');
  assert.equal(formatAge(60000), '1m');
  assert.equal(formatAge(75000), '1m 15s');
  assert.equal(formatAge(3600000), '1h');
  assert.equal(formatAge(5400000), '1h 30m');
  assert.equal(formatAge(90000000), '1d 1h');
});

test('buildObjectsModel collects symbols, feeds with monotonic ages, indicators with status reasons, and drawings', () => {
  const fx = sampleFixture();
  const model = buildObjectsModel({
    ...fx,
    lockedMap: { 'NQ|ind:vwap:0': true },
  });

  // Symbols: both open charts with honest data tiers
  assert.equal(model.symbols.length, 2);
  assert.equal(model.symbols[0].root, 'NQ');
  assert.equal(model.symbols[0].active, true);
  assert.equal(model.symbols[0].dataTier, 'MBO · exact');
  assert.equal(model.symbols[0].tfText, '5m');
  assert.equal(model.symbols[1].root, 'NIFTY_SPOT');
  assert.equal(model.symbols[1].active, false);
  assert.equal(model.symbols[1].dataTier, 'Index · price only');

  // Feeds: transport + NQ + NIFTY_SPOT + NIFTY (from hub.status.symbols)
  assert.equal(model.feeds[0].id, 'transport');
  assert.equal(model.feeds[0].statusText, 'Connected');
  assert.equal(model.feeds[0].ageText, '350ms');
  const nqFeed = model.feeds.find(f => f.id === 'NQ');
  assert.equal(nqFeed.statusText, 'Live');
  assert.equal(nqFeed.ageMs, 250);
  assert.equal(nqFeed.ageText, '250ms');
  const niftyFeed = model.feeds.find(f => f.id === 'NIFTY');
  assert.equal(niftyFeed.statusText, 'Live');
  assert.equal(niftyFeed.ageMs, 500);
  assert.equal(niftyFeed.ageText, '500ms');

  // Indicators: 1 built-in study + 4 library indicators with status reasons & lock
  assert.equal(model.indicators.length, 5);
  assert.equal(model.indicators[0].kind, 'study');
  assert.equal(model.indicators[0].id, 'svp');
  const vwap = model.indicators.find(i => i.id === 'vwap');
  assert.equal(vwap.locked, true);
  assert.equal(vwap.statusText, 'Anchored 18:00 ET');
  const ice = model.indicators.find(i => i.id === 'iceberg');
  assert.equal(ice.statusKind, 'needs-orders');
  assert.equal(ice.statusTone, 'warn');
  assert.equal(ice.blocking, true);
  const rsi = model.indicators.find(i => i.id === 'rsi');
  assert.equal(rsi.statusKind, 'error');
  assert.equal(rsi.statusTone, 'danger');

  // Drawings: normal, locked, and tf-hidden
  assert.equal(model.drawings.length, 3);
  assert.equal(model.drawings[0].selected, true);
  assert.equal(model.drawings[1].locked, true);
  assert.equal(model.drawings[1].reason, 'Locked');
  assert.equal(model.drawings[2].tfHidden, true);
  assert.equal(model.drawings[2].effectiveHidden, true);
  assert.equal(model.drawings[2].reason, 'Hidden on 5m');
});

test('feed ages advance monotonically when status snapshot freezes', () => {
  // 20 seconds elapse on the monotonic clock with no new status frame
  const fx = sampleFixture({ monoNow: MONO + 20000, now: NOW + 20000 });
  const model = buildObjectsModel(fx);
  const nifty = model.feeds.find(f => f.id === 'NIFTY');
  assert.match(nifty.statusText, /Feed status stale 20s/);
  assert.equal(nifty.tone, 'warn');
  assert.equal(nifty.ageMs, 20500); // 500ms original + 20000ms elapsed
  assert.equal(nifty.ageText, '20s');
});

test('search and section filter work across all four object types including status reasons and lock state', () => {
  const model = buildObjectsModel({
    ...sampleFixture(),
    lockedMap: { 'NQ|ind:vwap:0': true },
  });

  const all = filterObjectsModel(model);
  assert.equal(all.totalCount, model.symbols.length + model.feeds.length + model.indicators.length + model.drawings.length);
  assert.equal(all.matchCount, all.totalCount);

  // Search by indicator status reason
  const byReason = filterObjectsModel(model, { query: 'order-by-order' });
  assert.equal(byReason.matchCount, 1);
  assert.equal(byReason.sections.indicators[0].id, 'iceberg');

  // Search by locked across both indicators and drawings
  const byLocked = filterObjectsModel(model, { query: 'locked' });
  assert.deepEqual(byLocked.sections.indicators.map(x => x.id), ['vwap']);
  assert.deepEqual(byLocked.sections.drawings.map(x => x.id), ['2']);

  // Section filter isolates feeds only
  const feedsOnly = filterObjectsModel(model, { section: 'feeds' });
  assert.equal(feedsOnly.sections.symbols.length, 0);
  assert.equal(feedsOnly.sections.indicators.length, 0);
  assert.equal(feedsOnly.sections.drawings.length, 0);
  assert.equal(feedsOnly.sections.feeds.length, model.feeds.length);
});

test('renderObjectsBodyHTML disables delete on locked items, expands collapsed sections on search, and escapes HTML', () => {
  const fx = sampleFixture();
  fx.activeChart.drawings.items[0].name = '<img src=x onerror=alert(1)> Trend';
  fx.activeChart.inds.list[1].def.title = '<b>Orderflow</b>';

  const model = buildObjectsModel({ ...fx, lockedMap: { 'NQ|ind:vwap:0': true } });
  const filtered = filterObjectsModel(model);
  const html = renderObjectsBodyHTML(filtered, { collapsed: { drawings: true } });

  // Escaping check
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<b>Orderflow<\/b>/);
  assert.match(html, /&lt;b&gt;Orderflow&lt;\/b&gt;/);

  // Locked indicator has disabled delete button with unlock tooltip
  assert.match(html, /data-uid="10"[\s\S]*data-a="del"[^>]*disabled aria-disabled="true"/);
  assert.match(html, /Unlock to remove/);

  // Drawings section is collapsed when not searching
  assert.match(html, /data-sec-toggle="drawings" aria-expanded="false"/);
  assert.doesNotMatch(html, /Demand Zone/);

  // Searching auto-expands collapsed sections so matches remain visible
  const searchMatch = filterObjectsModel(model, { query: 'Demand' });
  const searchHtml = renderObjectsBodyHTML(searchMatch, { query: 'Demand', collapsed: { drawings: true } });
  assert.match(searchHtml, /Demand Zone/);
  assert.match(searchHtml, /data-id="2"[\s\S]*data-a="del"[^>]*disabled aria-disabled="true"/);

  // No-match empty state escapes query and offers reset button
  const none = filterObjectsModel(model, { query: '<script>x</script>' });
  const noneHtml = renderObjectsBodyHTML(none, { query: '<script>x</script>' });
  assert.doesNotMatch(noneHtml, /<script>/);
  assert.match(noneHtml, /&lt;script&gt;x&lt;\/script&gt;/);
  assert.match(noneHtml, /data-act="clear-filter"/);
});

test('backward compatibility: minimal chart mock without hub or activeStudies builds cleanly', () => {
  const minimalChart = {
    s: { root: 'NQ', tf: 300 },
    drawings: { items: [{ id: 7, type: 'hline', pts: [] }], sel: null, label: () => 'H-Line', iconForType: () => 'minus' },
    inds: { list: [{ uid: 1, id: 'sma', def: { title: 'SMA', position: 'overlay' }, visible: true, result: null }] },
  };
  const model = buildObjectsModel({ activeChart: minimalChart });
  assert.equal(model.symbols.length, 1);
  assert.equal(model.feeds.length, 0);
  assert.equal(model.indicators.length, 1);
  assert.equal(model.drawings.length, 1);
  assert.equal(typeof ObjectsPanel, 'function');
});
