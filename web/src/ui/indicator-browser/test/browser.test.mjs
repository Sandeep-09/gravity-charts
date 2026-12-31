import test from 'node:test';
import assert from 'node:assert/strict';
import { INDICATORS } from '../../../indicators/index.js';
import { STUDIES } from '../../../chart/studies.js';
import { normalizeWord, matchSynonymGroups, searchIndicators, scoreIndicator } from '../synonyms.js';
import {
  IndicatorFavourites,
  IndicatorTemplates,
  STARTER_TEMPLATES,
  checkIndicatorAvailability,
  entryKey,
} from '../state.js';
import { computePreviewResult } from '../preview.js';
import { buildIndicatorCatalog, indicatorRowHTML, templateCardHTML } from '../browser.js';

function memoryStore(initial = null, ok = true) {
  let raw = initial == null ? null : JSON.stringify(initial);
  return {
    get() { return raw == null ? null : JSON.parse(raw); },
    set(_, v) { if (ok) raw = JSON.stringify(v); return ok; },
  };
}

test('plain-word synonym search finds expected indicators locally without exact names', () => {
  assert.equal(normalizeWord('whales'), 'whale');
  assert.equal(normalizeWord('boxes'), 'box');
  assert.equal(normalizeWord('volatilities'), 'volatility');

  const catalog = buildIndicatorCatalog();
  const topIds = (q, n = 8) => searchIndicators(q, catalog).slice(0, n).map(h => h.entry.key);

  // "overbought" -> RSI, Stochastic, Williams %R, CCI, MFI
  const ob = topIds('overbought');
  assert.ok(ob.includes('ind:rsi'), `expected ind:rsi in ${ob}`);
  assert.ok(ob.includes('ind:stoch'), `expected ind:stoch in ${ob}`);
  assert.ok(ob.includes('ind:williamsr'), `expected ind:williamsr in ${ob}`);

  // "whales" -> Big Trades, Volume Bubbles, CVD by Size, built-in Bubbles
  const whales = topIds('whales');
  assert.ok(whales.includes('ind:bigtrades'), `expected ind:bigtrades in ${whales}`);
  assert.ok(whales.includes('ind:volumebubbles'), `expected ind:volumebubbles in ${whales}`);
  assert.ok(whales.includes('study:bubbles'), `expected study:bubbles in ${whales}`);

  // "resting liquidity" -> Order Book Depth, Pressure, Heatmap, Order Book Profile
  const liq = topIds('resting liquidity');
  assert.ok(liq.includes('ind:orderbookdepth'), `expected ind:orderbookdepth in ${liq}`);
  assert.ok(liq.includes('study:heatmap'), `expected study:heatmap in ${liq}`);

  // "buyers vs sellers" -> CVD, Delta, Delta %, Flow Dominance
  const flow = topIds('buyers vs sellers', 12);
  assert.ok(flow.includes('ind:cvd'), `expected ind:cvd in ${flow}`);
  assert.ok(flow.includes('ind:delta'), `expected ind:delta in ${flow}`);

  // "interest rates" -> Economic Series; "hedge funds" -> CFTC COT; "gamma" -> GEX
  assert.ok(topIds('interest rates', 5).includes('ind:economic'));
  assert.ok(topIds('hedge funds', 5).includes('ind:cot'));
  assert.ok(topIds('gamma', 12).includes('ind:gex'));
  assert.ok(topIds('gamma', 5).every(k => catalog.find(e => e.key === k).group === 'Options / GEX'), topIds('gamma', 5).join());
  assert.ok(topIds('choppy', 6).includes('ind:adx'));
  assert.ok(topIds('yesterday high', 6).includes('ind:previoussession'));

  // Exact title always outranks synonym match
  const rsiExact = scoreIndicator('rsi', catalog.find(e => e.key === 'ind:rsi'));
  const rsiSyn = scoreIndicator('overbought', catalog.find(e => e.key === 'ind:rsi'));
  assert.equal(rsiExact.score, 150);
  assert.ok(rsiSyn.score > 0 && rsiSyn.score < rsiExact.score);
  assert.ok(rsiSyn.matchReason.length > 0);
  assert.ok(matchSynonymGroups('squeeze').length >= 1);
});

test('IndicatorFavourites toggles, deduplicates and survives corrupted storage', () => {
  const storage = memoryStore(['ind:rsi', 'ind:rsi', 42, '', 'study:svp']);
  const favs = new IndicatorFavourites({ storage });
  assert.deepEqual(favs.list(), ['ind:rsi', 'study:svp']);
  assert.equal(favs.has('ind:rsi'), true);
  assert.equal(favs.has('ind:ema'), false);

  assert.deepEqual(favs.toggle('ind:ema'), { on: true, saved: true });
  assert.deepEqual(favs.list(), ['ind:rsi', 'study:svp', 'ind:ema']);
  assert.deepEqual(favs.toggle('ind:rsi'), { on: false, saved: true });
  assert.deepEqual(favs.list(), ['study:svp', 'ind:ema']);
  favs.clear();
  assert.deepEqual(favs.list(), []);
});

test('IndicatorTemplates saves, replaces case-insensitively, rejects invalid inputs and validates starter sets', () => {
  const storage = memoryStore();
  const tpls = new IndicatorTemplates({ storage });

  // Every starter template references real indicators / studies
  const studyIds = new Set(STUDIES.map(s => s.id));
  for (const st of STARTER_TEMPLATES) {
    assert.ok(st.indicators.length + st.studies.length > 0);
    for (const i of st.indicators) assert.ok(INDICATORS[i.id], `starter ${st.id} unknown ind ${i.id}`);
    for (const s of st.studies) assert.ok(studyIds.has(s.id), `starter ${st.id} unknown study ${s.id}`);
  }

  assert.equal(tpls.save('   ', { indicators: [{ id: 'ema' }] }), 'unnamed');
  assert.equal(tpls.save('Empty', { indicators: [], studies: [] }), 'empty');
  assert.equal(tpls.save('  Morning  Desk ', { indicators: [{ id: 'ema', inputs: { period: 20 } }], studies: [{ id: 'svp' }] }, 1000), 'saved');
  assert.equal(tpls.save('morning desk', { indicators: [{ id: 'rsi' }] }, 2000), 'replaced');

  const saved = tpls.list();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].name, 'morning desk');
  assert.deepEqual(saved[0].indicators, [{ id: 'rsi' }]);

  assert.equal(tpls.delete('MORNING DESK'), true);
  assert.deepEqual(tpls.list(), []);

  // Refused storage reports 'failed'
  const failing = new IndicatorTemplates({ storage: memoryStore(null, false) });
  assert.equal(failing.save('Test', { indicators: [{ id: 'sma' }] }), 'failed');
});

test('checkIndicatorAvailability enforces CME exact, NSE estimate and price-only index rules', () => {
  const cmeNQ = { root: 'NQ', symbol: 'NQZ6', exchange: 'CME', kind: 'FUT', provider: 'Probe', volumeAvailable: true };
  const nseFut = { root: 'NIFTY', symbol: 'NIFTYZ6', exchange: 'NSE', kind: 'FUT', provider: 'Dhan', tz: 'Asia/Kolkata', volumeAvailable: true };
  const nseIdx = { root: 'NIFTY_SPOT', symbol: 'NIFTY_SPOT', exchange: 'NSE', kind: 'INDEX', provider: 'Dhan', tz: 'Asia/Kolkata', volumeAvailable: false };

  // Price-only RSI works everywhere
  assert.equal(checkIndicatorAvailability(INDICATORS.rsi, cmeNQ).mode, 'exact');
  assert.equal(checkIndicatorAvailability(INDICATORS.rsi, nseFut).mode, 'exact');
  assert.equal(checkIndicatorAvailability(INDICATORS.rsi, nseIdx).mode, 'exact');

  // CVD: exact on CME, estimate on NSE futures, unavailable on price-only index
  assert.equal(checkIndicatorAvailability(INDICATORS.cvd, cmeNQ).mode, 'exact');
  const cvdNse = checkIndicatorAvailability(INDICATORS.cvd, nseFut);
  assert.equal(cvdNse.available, true);
  assert.equal(cvdNse.mode, 'estimate');
  assert.equal(cvdNse.badge, 'Estimate');
  const cvdIdx = checkIndicatorAvailability(INDICATORS.cvd, nseIdx);
  assert.equal(cvdIdx.available, false);
  assert.match(cvdIdx.reason, /price only/i);

  // Built-in study unavailable on price-only index, estimate on NSE futures
  const svp = { ...STUDIES.find(s => s.id === 'svp'), isStudy: true };
  assert.equal(checkIndicatorAvailability(svp, nseIdx).available, false);
  assert.equal(checkIndicatorAvailability(svp, nseFut).mode, 'estimate');

  // Options GEX unavailable on CME, available on NSE
  assert.equal(checkIndicatorAvailability(INDICATORS.gex, cmeNQ).available, false);
  assert.equal(checkIndicatorAvailability(INDICATORS.gex, nseFut).available, true);

  // Cboe Vol Index / CFTC COT / Open Interest / LVN are CME-only
  assert.equal(checkIndicatorAvailability(INDICATORS.volindex, cmeNQ).available, true);
  assert.equal(checkIndicatorAvailability(INDICATORS.volindex, nseFut).available, false);
  assert.equal(checkIndicatorAvailability(INDICATORS.cot, nseFut).available, false);
  const lvn = { ...STUDIES.find(s => s.id === 'lvn'), isStudy: true };
  assert.equal(checkIndicatorAvailability(lvn, cmeNQ).available, true);
  assert.equal(checkIndicatorAvailability(lvn, nseFut).available, false);

  // Nifty Market Profile only on NIFTY futures
  assert.equal(checkIndicatorAvailability(INDICATORS.marketprofile, nseFut).available, true);
  assert.equal(checkIndicatorAvailability(INDICATORS.marketprofile, cmeNQ).available, false);
  assert.equal(checkIndicatorAvailability(INDICATORS.marketprofile, nseIdx).available, false);
});

test('computePreviewResult computes real preview on loaded bars and falls back for external/empty data', () => {
  const bars = Array.from({ length: 40 }, (_, i) => ({
    t: 1700000000000 + i * 300000,
    o: 100 + i, h: 102 + i, l: 99 + i, c: 101 + i, v: 200, bv: 120, sv: 80, n: 20,
  }));
  const smaRes = computePreviewResult(INDICATORS.sma, { bars, tick: 0.25, symbol: 'NQZ6' });
  assert.ok(smaRes && smaRes.plots.length === 1);
  assert.ok(Number.isFinite(smaRes.plots[0].values[39]));

  // Too few bars -> falls back to illustrative preview (null)
  assert.equal(computePreviewResult(INDICATORS.sma, { bars: bars.slice(0, 3) }), null);
  // External / options indicators never fabricate preview data
  assert.equal(computePreviewResult(INDICATORS.gex, { bars }), null);
  assert.equal(computePreviewResult(INDICATORS.economic, { bars }), null);
});

test('browser HTML builders escape user/metadata strings and disable unavailable actions', () => {
  const row = indicatorRowHTML(
    { id: 'x', key: 'ind:x', title: '<svg onload=alert(1)>', group: 'Order Flow', position: 'pane', slotFree: true, isStudy: false },
    { availability: { available: false, mode: 'unavailable', badge: 'Unavailable', reason: 'No <data>' }, matchReason: '<b>word</b>' },
  );
  assert.doesNotMatch(row, /<svg onload/);
  assert.doesNotMatch(row, /<b>word/);
  assert.match(row, /disabled/);
  assert.match(row, /No &lt;data&gt;/);

  const catalog = buildIndicatorCatalog();
  const byKey = new Map(catalog.map(e => [e.key, e]));
  const idxMeta = { root: 'NIFTY_SPOT', symbol: 'NIFTY_SPOT', kind: 'INDEX', provider: 'Dhan', volumeAvailable: false };
  const card = templateCardHTML(
    { id: 't1', name: '<script>x</script>', builtin: false, indicators: [{ id: 'cvd' }], studies: [] },
    byKey,
    idxMeta,
  );
  assert.doesNotMatch(card, /<script>/);
  assert.match(card, /disabled/);
  assert.match(card, /1 of 1 item unavailable/);
  assert.equal(entryKey('cvd', true), 'study:cvd');
});
