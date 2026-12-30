import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMarketUniverse,
  computeOverview,
  evaluateMeasureSupport,
  filterScreenerRows,
  normalizeSymbol,
} from '../model.js';
import { evaluatePeriodSupport } from '../periods.js';
import { renderMarketHeaderHTML, normalizePreferences } from '../index.js';
import { renderHeatmapControlsHTML } from '../heatmap-view.js';
import { renderOverviewHTML } from '../overview-view.js';
import {
  renderScreenerChartsHTML,
  renderScreenerTableHTML,
  renderScreenerTilesHTML,
} from '../screener-view.js';
import { buildSymbolPageModel, renderSymbolPageHTML } from '../symbol-view.js';

const XSS_STR = '<img src=x onerror="alert(1)"> & "test"';

test('all view renderers escape HTML in symbol names, sectors and notes', () => {
  const dirty = normalizeSymbol(
    { id: 'EQ:BAD', root: 'EQ:BAD', symbol: 'EQ:BAD', underlying: 'BAD<script>', name: XSS_STR, exchange: 'NSE', kind: 'EQ', ltp: 120, prevClose: 100, dayVolume: 5000 },
    null,
    { sectorMap: { 'EQ:BAD': '<b>Sector</b>' } },
  );
  const items = [dirty];
  const periodStatuses = evaluatePeriodSupport(items, null);
  const rows = filterScreenerRows(items, {}, { hasSectors: true });

  const outputs = [
    renderMarketHeaderHTML({ tab: 'symbol', selectedItem: dirty, periodId: 'session', periodStatuses, totalCount: 1 }),
    renderHeatmapControlsHTML({ measures: evaluateMeasureSupport(items), includedCount: 1, omitted: [], sectorsAvailable: true }),
    renderOverviewHTML({ overview: computeOverview(items), scope: 'ALL', periodId: 'session' }),
    renderScreenerTableHTML(rows, { columnSet: 'overview' }, { hasSectors: true, periodStatuses }),
    renderScreenerChartsHTML(rows, { barsById: null }),
    renderScreenerTilesHTML(rows, {}),
    renderSymbolPageHTML(buildSymbolPageModel(dirty, { now: Date.parse('2026-12-30T11:00:00+05:30') })),
  ];

  for (const html of outputs) {
    assert.doesNotMatch(html, /<img\s+src=x/i, 'raw img tag must never appear');
    assert.doesNotMatch(html, /<script>/i, 'raw script tag must never appear');
    assert.doesNotMatch(html, /<b>Sector<\/b>/, 'raw sector tag must never appear');
  }
});

test('disabled periods and unavailable sector map render explicit disabled attributes and reasons', () => {
  const items = buildMarketUniverse({
    symbols: [
      { id: 'NIFTY_SPOT', root: 'NIFTY_SPOT', name: 'Nifty 50 Index', exchange: 'NSE', kind: 'INDEX', lastPrice: 24500, prevClose: 24400, volumeAvailable: false },
    ],
  });
  const periodStatuses = evaluatePeriodSupport(items, null);
  const header = renderMarketHeaderHTML({ tab: 'heatmap', periodId: 'session', periodStatuses, totalCount: 1 });
  assert.match(header, /data-mkt-period="session"[^>]*on/);
  assert.match(header, /data-mkt-period="1W"[^>]*disabled aria-disabled="true"/);
  assert.match(header, /Disabled periods \(1H, 1W, 1M, 3M, YTD, 1Y\)/);

  const hmControls = renderHeatmapControlsHTML({
    measures: evaluateMeasureSupport(items),
    measure: 'absChange',
    sectorsAvailable: false,
    grouped: false,
    includedCount: 1,
    omitted: [],
  });
  assert.match(hmControls, /data-hm-group="1"[^>]*disabled aria-disabled="true"/);
  assert.match(hmControls, /No sector map supplied/);
  assert.match(hmControls, /<option value="volume" disabled/);
});

test('screener small-chart view shows honest unavailable state when bars are not loaded and symbol page marks estimates & price-only indices', () => {
  const items = buildMarketUniverse({
    symbols: [
      { id: 'NIFTY_SPOT', root: 'NIFTY_SPOT', name: 'Nifty 50 Index', exchange: 'NSE', provider: 'Dhan', kind: 'INDEX', lastPrice: 24450, prevClose: 24300, volumeAvailable: false },
    ],
    watchlist: [
      { id: 'EQ:HDFCBANK', kind: 'EQ', underlying: 'HDFCBANK', name: 'HDFC Bank', ltp: 1780, prevClose: 1750, chgPct: 1.714, chgReference: 'broker_previous_session_close', dayVolume: 5000000, dayDelta: 120000 },
    ],
  });
  const rows = filterScreenerRows(items, {});
  const chartsHtml = renderScreenerChartsHTML(rows, { barsById: null });
  assert.match(chartsHtml, /No bar history loaded/);
  assert.doesNotMatch(chartsHtml, /<canvas/);

  // Symbol page for index shows Price only and Unavailable volume
  const idxModel = buildSymbolPageModel(items.find(i => i.id === 'NIFTY_SPOT'), { now: Date.parse('2026-12-30T11:00:00+05:30') });
  const idxHtml = renderSymbolPageHTML(idxModel);
  assert.match(idxHtml, /Price only/);
  assert.match(idxHtml, /Unavailable/);

  // Symbol page for NSE stock labels broker prior close & estimated value/delta as "estimate"
  const eqModel = buildSymbolPageModel(items.find(i => i.id === 'EQ:HDFCBANK'), { now: Date.parse('2026-12-30T11:00:00+05:30') });
  const eqHtml = renderSymbolPageHTML(eqModel);
  assert.match(eqHtml, /<em class="mkt-est-tag">estimate<\/em>/);
});

test('normalizePreferences recovers cleanly from corrupt or legacy stored values', () => {
  const clean = normalizePreferences({
    tab: 'bogus',
    scope: 'CRYPTO',
    measure: 'marketCap',
    scaleCap: 99,
    activityBy: 'invalid',
    screener: { viewMode: '3d', columnSet: 'fake', direction: 0, sort: 'nonexistent' },
  });
  assert.equal(clean.tab, 'heatmap');
  assert.equal(clean.scope, 'ALL');
  assert.equal(clean.measure, 'volume');
  assert.equal(clean.scaleCap, 3);
  assert.equal(clean.activityBy, 'volume');
  assert.equal(clean.screener.viewMode, 'list');
  assert.equal(clean.screener.columnSet, 'overview');
  assert.equal(clean.screener.direction, -1);
  assert.equal(clean.screener.sort, 'volume');
});
