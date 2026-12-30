// The real IndicatorSet on a small chart: saving, themes, intervals and what compute() is given.
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.location ??= { protocol: 'http:', host: 'fixture' };
globalThis.WebSocket = class { close() {} send() {} };
globalThis.fetch = async () => Response.json([]);
const data = new Map();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) } });
for (const name of ['setTimeout', 'setInterval']) { const start = globalThis[name]; globalThis[name] = (...a) => start(...a).unref(); }
const { Chart } = await import('../chart.js');
const { IndicatorSet, loadRegistry, registry } = await import('../indicators.js');
const { applyTheme, THEMES } = await import('../theme.js');
const { stockChartDefaults } = await import('../../data/watchlist.js');
const { presets } = await import('../../data/indicator-presets.js');
await loadRegistry();

const T0 = 1_792_587_600_000;
function chart(settings = {}, t) {
  const bars = Array.from({ length: 60 }, (_, i) => ({ t: T0 + i * 300000, o: 10, h: 12, l: 9, c: 10 + i % 3, v: 5, bv: 3, sv: 2, fp: [[40, 2, 3]] }));
  const ch = Object.create(Chart.prototype);
  Object.assign(ch, { s: { root: 'NQ', tf: 300, type: 'candles', studyInputs: {}, studyHidden: {}, indicators: [], ...settings }, panes: [], ro: 5, spacing: 6, W: 800, H: 600,
    series: { bars, ready: true }, sym: { meta: { symbol: 'NQZ6', tick: .25, decimals: 2 }, tape: [], ensureTape() {}, fullTape: () => [] },
    layout() {}, invalidate() {}, emit() {}, attach() {}, app: { setBigMin() {} }, legend: { render() {}, updateThrottled() {} } });
  ch.inds = new IndicatorSet(ch); t.after(() => ch.inds.close());
  return ch;
}
/** Run a stand-in definition through the host and record what compute() receives. */
function probe(ch, def, over = {}) {
  const seen = [], d = { id: 'probe', needs: ['bars'], inputs: [], ...def, compute: ctx => { seen.push(ctx); return { plots: [{ id: 'p', values: ctx.bars.map(() => 1) }], shapes: [] }; } };
  const ind = { uid: 9999, id: 'probe', def: d, inputs: {}, own: {}, tfs: null, visible: true, ...over };
  ch.inds.list.push(ind); ch.inds.compute(ind);
  return { ind, seen };
}

test('compute gets concrete colours, and again after a theme change', t => {
  t.after(() => applyTheme('dark', null));
  const ch = chart({}, t), { seen } = probe(ch, { inputs: [{ name: 'c', type: 'color', default: 'theme:up' }] }, { inputs: { c: 'theme:up' } });
  applyTheme('light', null); ch.inds.syncTheme(); ch.inds.syncTheme();
  assert.deepEqual(seen.map(x => x.inputs.c), [THEMES.dark.up, THEMES.light.up]);
});
test('an old saved layout keeps chosen colours and is stored in the new form', t => {
  const ch = chart({ indicators: [{ id: 'sma', inputs: { colors: ['#123456'], period: 30 }, visible: false }, { id: 'ema', inputs: { colors: ['red'], period: 9 }, visible: true }] }, t);
  assert.deepEqual(ch.inds.list.map(x => x.own), [{ colors: ['#123456'] }, {}]);
  ch.inds.save();
  assert.equal(ch.s.indicators[0].inputs.colors[0], '#123456'); assert.equal(ch.s.indicators[0].inputs.period, 30); assert.equal(ch.s.indicators[0].visible, false);
  assert.equal('colors' in ch.s.indicators[1].inputs, false); assert.equal(ch.s.indicators[1].v, 2);
});
test('visibility per interval is saved, skips the calculation and explains itself', t => {
  const ch = chart({}, t), ind = ch.inds.add('sma');
  ch.inds.setSettings(ind.uid, { inputs: { period: 5 }, own: {}, tfs: [60] });
  assert.equal(ind.result, null); assert.equal(ch.inds.status(ind).text, 'Not shown on 5 minutes');
  assert.deepEqual(ch.s.indicators[0].tfs, [60]);
  ch.s.tf = 60; ch.inds.recompute(); assert.equal(ch.inds.status(ind), null);
});
test('"my default" is used for a new indicator but never for a saved one', t => {
  t.after(() => presets.clearDefault('ind:sma'));
  presets.saveDefault('ind:sma', { inputs: { period: 77, colors: ['#abcdef'] }, tfs: [300] });
  const ch = chart({ indicators: [{ id: 'sma', inputs: { period: 9 }, visible: true, v: 2 }] }, t), added = ch.inds.add('sma');
  assert.equal(ch.inds.list[0].inputs.period, 9);
  assert.deepEqual([added.inputs.period, added.inputs.colors, added.tfs], [77, ['#abcdef'], [300]]);
});
test('switching a study on shows it on this interval; its dialog may hide it', t => {
  const ch = chart({}, t);
  ch.setStudy('vvp', true, { va: 60 }, [60]); assert.equal(ch.studyVis('vvp'), false); assert.equal(ch.studyStatus('vvp').kind, 'interval');
  ch.setStudy('vvp', true); assert.equal(ch.studyVis('vvp'), true); assert.deepEqual(ch.s.studyTfs.vvp, [60, 300]); assert.equal(ch.studyIn('vvp').va, 60);
});
test('the imbalance count uses the chart footprint row size, in ticks', t => {
  const ticks = settings => probe(chart(settings, t), { needs: ['bars', 'footprint'] }).seen[0].footprintRowTicks;
  assert.equal(ticks({ studyInputs: { footprint: { rowTicks: 4 } } }), 4);
  assert.equal(ticks({ root: 'NIFTY' }), 25);
  assert.equal(ticks({}), 0, 'auto regroups with zoom, so the count keeps the symbol default');
});
test('a stock row size is stored in ticks already, so the count gets it unconverted', t => {
  const s = stockChartDefaults({ root: 'EQ:TEST' }, { id: 'EQ:TEST', tick: .05 }, 1000); // 0.05% of 1000 = 0.50 = 10 ticks
  assert.equal(s.studyInputs.footprint.rowTicks, 10);
  assert.equal(probe(chart({ root: 'EQ:TEST', studyInputs: s.studyInputs }, t), { needs: ['bars', 'footprint'] }).seen[0].footprintRowTicks, 10);
});
test('changing the footprint row size recounts at once', t => {
  const ch = chart({}, t), { seen } = probe(ch, { needs: ['bars', 'footprint'] });
  ch.setStudy('footprint', null, { rowTicks: 8 });
  assert.equal(seen.at(-1).footprintRowTicks, 8);
  assert.ok(registry().imbalancecount);
});
test('behind and alone are saved, restored, and only one indicator can be alone', t => {
  const ch = chart({ indicators: [{ id: 'sma', v: 2, inputs: {}, visible: true, behind: true }, { id: 'rsi', v: 2, inputs: {}, visible: true }] }, t), [sma, rsi] = ch.inds.list;
  assert.equal(ch.inds.solo, null); assert.equal(ch.inds.hidesPrice(), false);
  ch.inds.setSolo(rsi.uid); assert.equal(ch.inds.solo, rsi); assert.equal(ch.inds.shown(sma), false); assert.equal(ch.inds.hidesPrice(), true);
  assert.deepEqual(ch.s.indicators.map(x => [x.behind, x.solo]), [[true, undefined], [undefined, true]]);
  ch.inds.toggle(rsi.uid); assert.equal(ch.inds.solo, null, 'hiding it brings the chart back'); assert.equal(ch.inds.shown(sma), true);
  ch.inds.setSolo(sma.uid); assert.deepEqual(ch.inds.list.map(x => x.solo), [true, false]); ch.inds.setSolo(null); assert.equal(ch.inds.solo, null);
});
test('one pane indicator alone takes the chart; overlays draw once, on their side of the candles', t => {
  const ch = chart({ indicators: [{ id: 'sma', v: 2, inputs: {}, behind: true }, { id: 'ema', v: 2, inputs: {} }, { id: 'rsi', v: 2, inputs: {} }, { id: 'macd', v: 2, inputs: {} }] }, t), drawn = [];
  delete ch.layout; ch.studyVis = () => false; ch.layout(); assert.equal(ch.panes.length, 3);
  ch.inds.setSolo(ch.inds.list[2].uid); assert.equal(ch.panes.length, 2); assert.ok(ch.panes[0].h < 60 && ch.panes[1].h > 400); assert.equal(ch.paneAt(10), null);
  ch.inds.setSolo(null); assert.equal(ch.panes.length, 3); assert.equal(ch.paneAt(10).kind, 'main');
  ch.inds.recompute(); ch.inds.drawResult = (c, p, x) => drawn.push(x.id);
  ch.inds.drawBehind(null, ch.panes[0], 0, 59); assert.deepEqual(drawn, ['sma']); ch.inds.drawOverlays(null, ch.panes[0], 0, 59); assert.deepEqual(drawn, ['sma', 'ema']);
});
test('copying to other charts keeps settings, skips the same one and reports a full chart', async t => {
  const { copyIndicators, copyMessage } = await import('../../ui/layouts/indicator-menu.js');
  const a = chart({}, t), b = chart({}, t), full = chart({}, t); a.inds.add('sma', { period: 33 }); a.inds.setBehind(a.inds.list[0].uid, true);
  for (let i = 0; i < 10; i++) full.inds.add('rsi', { period: 5 + i });
  const r = copyIndicators([a, b, full], a, a.inds.list); assert.deepEqual(r, { copied: 1, same: 0, full: 1 }); assert.deepEqual([b.inds.list[0].inputs.period, b.inds.list[0].behind, a.inds.list.length], [33, true, 1]);
  assert.deepEqual(copyIndicators([a, b], a, a.inds.list), { copied: 0, same: 1, full: 0 }); assert.match(copyMessage(r), /Copied 1 indicator\. 1 did not fit/);
});
test('an option indicator gets the shared option answer, and says why when there is none', async t => {
  const ch = chart({}, t), ind = ch.inds.add('gexProfile'); assert.equal(ch.inds.status(ind).kind, 'loading');
  ch.inds.sources.entries.clear(); ch.inds.sources.request = async () => Response.json({ status: 'off', message: 'Switched off here' });
  ch.inds.recompute(); await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r)); ch.inds.recompute();
  assert.equal(ch.inds.status(ind).kind, 'unavailable'); assert.equal(ch.inds.status(ind).detail, 'Switched off here');
});
