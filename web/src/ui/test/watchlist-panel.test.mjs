import test from 'node:test';
import assert from 'node:assert/strict';
import { COLUMN_BY_ID, defaultColumns, visibleColumns } from '../../data/watchlist/state.js';
import {
  formatSummaryVolume,
  renderGroupHeaderHTML,
  renderRowCellHTML,
  renderSummaryCellsHTML,
} from '../watchlist/render-helpers.js';

test('row cells escape HTML payloads in symbol, company, sector and note fields', () => {
  const row = {
    id: 'EQ:XSS',
    underlying: '<script>bad</script>',
    name: '<img src=x onerror=alert(1)>',
    assetType: 'Cash equity',
    exchange: 'NSE',
    sector: '<b>Tech</b>',
    decimals: 2,
    ltp: 100.5,
    chg: 2.5,
    chgPct: 2.55,
    dayVolume: 12000,
    dayDelta: 3000,
    volumeAvailable: true,
    flowCoverage: 'estimated',
    quantityUnit: 'shares',
  };
  const note = 'Watch <svg onload=alert(1)> level';

  const symHtml = renderRowCellHTML(COLUMN_BY_ID.symbol, row, { pinned: false, flag: null, note, stale: false });
  assert.doesNotMatch(symHtml, /<script>|<img|<svg/);
  assert.match(symHtml, /&lt;script&gt;bad&lt;\/script&gt;/);
  assert.match(symHtml, /&lt;img src=x onerror=alert\(1\)&gt;/);

  const sectorHtml = renderRowCellHTML(COLUMN_BY_ID.sector, row, { pinned: false, flag: null, note, stale: false });
  assert.doesNotMatch(sectorHtml, /<b>/);
  assert.match(sectorHtml, /&lt;b&gt;Tech&lt;\/b&gt;/);

  const noteHtml = renderRowCellHTML(COLUMN_BY_ID.note, row, { pinned: false, flag: null, note, stale: false });
  assert.doesNotMatch(noteHtml, /<svg/);
  assert.match(noteHtml, /&lt;svg onload=alert\(1\)&gt;/);
});

test('row cells label estimated delta, broker previous close, stale prices and price-only indices truthfully', () => {
  const eqRow = {
    id: 'EQ:SBIN',
    underlying: 'SBIN',
    name: 'State Bank',
    decimals: 2,
    ltp: 820.25,
    chgPct: 1.25,
    chgReference: 'broker_previous_session_close',
    dayVolume: 500000,
    dayDelta: 12500,
    volumeAvailable: true,
    flowCoverage: 'estimated',
    quantityUnit: 'shares',
  };
  const chgHtml = renderRowCellHTML(COLUMN_BY_ID.chgPct, eqRow, { pinned: false, flag: null, note: '', stale: false });
  assert.match(chgHtml, /≈\+1\.25%/);

  const deltaHtml = renderRowCellHTML(COLUMN_BY_ID.dayDelta, eqRow, { pinned: false, flag: null, note: '', stale: false });
  assert.match(deltaHtml, /\(estimate\)/);
  assert.match(deltaHtml, /\+12\.5K/);

  const ltpStale = renderRowCellHTML(COLUMN_BY_ID.ltp, eqRow, { pinned: false, flag: null, note: '', stale: true });
  assert.match(ltpStale, /stale/);

  const indexRow = {
    id: 'NIFTY_SPOT',
    underlying: 'NIFTY 50',
    name: 'Nifty 50 Index',
    decimals: 2,
    ltp: 24100,
    dayVolume: null,
    dayDelta: null,
    volumeAvailable: false,
    flowCoverage: 'unavailable',
    quantityUnit: null,
  };
  const idxVol = renderRowCellHTML(COLUMN_BY_ID.dayVolume, indexRow, { pinned: false, flag: null, note: '', stale: false });
  assert.match(idxVol, /Volume unavailable for index/);
  assert.match(idxVol, />—</);

  const idxDelta = renderRowCellHTML(COLUMN_BY_ID.dayDelta, indexRow, { pinned: false, flag: null, note: '', stale: false });
  assert.match(idxDelta, /Order flow unavailable/);
  assert.match(idxDelta, />—</);
});

test('group header and summary cells render accessible labels, stats and escape section titles', () => {
  const grpHtml = renderGroupHeaderHTML({
    key: 'sec-1',
    label: 'A & <B> Leaders',
    count: 4,
    collapsed: false,
    isCustomSection: true,
    sectionId: 'sec-1',
    stats: { avgChgPct: 1.45 },
  });
  assert.match(grpHtml, /A &amp; &lt;B&gt; Leaders/);
  assert.match(grpHtml, /\+1\.45%/);
  assert.match(grpHtml, /data-sec-action="rename"/);
  assert.match(grpHtml, /aria-expanded="true"/);

  const cols = visibleColumns(defaultColumns());
  const sumHtml = renderSummaryCellsHTML(cols, {
    count: 5,
    pinnedCount: 2,
    flaggedCount: 1,
    notedCount: 1,
    advancers: 3,
    decliners: 2,
    avgChgPct: 0.75,
    totalVolume: 250000,
    volumeUnit: 'shares',
    volumeByUnit: { shares: 250000 },
    totalDelta: null,
    deltaUnit: null,
    deltaByUnit: {},
    totalOi: null,
    oiUnit: null,
    oiByUnit: {},
  });
  assert.match(sumHtml, /▲3/);
  assert.match(sumHtml, /▼2/);
  assert.match(sumHtml, /\+0\.75%/);
  assert.match(sumHtml, /250\.0K/);
});

test('formatSummaryVolume formats single-unit totals and labels mixed units honestly', () => {
  const single = formatSummaryVolume(150000, 'shares', { shares: 150000 });
  assert.equal(single.text, '150.0K');
  assert.match(single.title, /150,000 shares/);

  const mixed = formatSummaryVolume(null, 'mixed', { contracts: 500000, shares: 2500000 });
  assert.equal(mixed.text, 'Mixed');
  assert.match(mixed.title, /500\.0K contracts/);
  assert.match(mixed.title, /2\.50M shares/);

  const empty = formatSummaryVolume(null, null, {});
  assert.equal(empty.text, '—');
});
