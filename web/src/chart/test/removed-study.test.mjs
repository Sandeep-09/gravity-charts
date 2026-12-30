import test from 'node:test';
import assert from 'node:assert/strict';
import { createChartSettings, migrateChartSettings } from '../../data/chart-settings.js';

// Layouts saved while the Kronos study existed must still load. The real chart methods run on
// the saved settings. Importing the chart starts the market hub, so its network is replaced and
// its perpetual timers are unreferenced to let the test process exit.
globalThis.location ??= { protocol: 'http:', host: 'fixture' };
globalThis.WebSocket = class { close() {} send() {} };
globalThis.fetch = async () => Response.json([]);
for (const name of ['setTimeout', 'setInterval']) {
  const start = globalThis[name];
  globalThis[name] = (...args) => start(...args).unref();
}
const { Chart } = await import('../chart.js');
const { IndicatorSet, loadRegistry } = await import('../indicators.js');

const DEFAULTS = { root: 'NQ', tf: 300, type: 'candles', svp: true, studyInputs: {}, studyHidden: {}, indicators: [] };
const savedState = () => ({ workspaces: [{ charts: [{
  root: 'NQ', tf: 300, type: 'candles', svp: true, cvd: true, kronos: true,
  studyInputs: { kronos: { horizon: 60, opacity: .2 }, svp: { width: 40 } },
  studyHidden: { kronos: true, cvd: true }, indicators: [{ id: 'kronos', inputs: {}, visible: true }],
}] }] });

function load() {
  const saved = migrateChartSettings(JSON.parse(JSON.stringify(savedState()))).workspaces[0].charts[0];
  const ch = Object.create(Chart.prototype);
  Object.assign(ch, { s: createChartSettings(DEFAULTS, saved), panes: [], layout() {}, invalidate() {}, emit() {},
    legend: { render() {}, updateThrottled() {} } });
  return ch;
}

test('a saved chart with the removed study loads and keeps its other studies', async t => {
  await loadRegistry();
  const ch = load();
  ch.inds = new IndicatorSet(ch);
  t.after(() => ch.inds.close());
  assert.equal(ch.inds.list.length, 0);
  assert.deepEqual(ch.activeStudies(), ['svp', 'cvd']);
  assert.equal(ch.studyVis('svp'), true);
  assert.equal(ch.studyVis('cvd'), false);
  assert.equal(ch.studyIn('svp').width, 40);
});

test('changing other studies still works with the removed study in saved settings', t => {
  const ch = load();
  ch.inds = new IndicatorSet(ch);
  t.after(() => ch.inds.close());
  ch.toggleStudyHidden('cvd');
  assert.equal(ch.studyVis('cvd'), true);
  ch.setStudy('svp', false);
  assert.deepEqual(ch.activeStudies(), ['cvd']);
  ch.setOpt('volume', false);
  assert.equal(ch.s.volume, false);
});
