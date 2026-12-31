import test from 'node:test';
import assert from 'node:assert/strict';
import { T, applyTheme } from '../../chart/theme.js';
import { alertLineSpecs, drawAlertLines, drawAlertAxisTags } from '../alerts/lines.js';

function fakeChart(overrides = {}) {
  const main = { id: 'main', kind: 'main', top: 0, h: 400, lo: 29900, hi: 30100, log: false };
  const rsiPane = { id: 'ind:1', kind: 'ind', ind: { id: 'rsi' }, top: 400, h: 120, lo: 0, hi: 100 };
  const panes = [main, rsiPane];
  return {
    s: { root: 'NQ', tf: 300 },
    decimals: 2,
    plotW: 800,
    plotH: 520,
    W: 880,
    H: 550,
    panes,
    bars: [
      { t: 1000, c: 30000 },
      { t: 2000, c: 30020 },
      { t: 3000, c: 30040 },
    ],
    sym: { lastTs: 3000 },
    y(p, v) { return p.top + (p.hi - v) / (p.hi - p.lo) * p.h; },
    fmtAxis: (_p, v) => v.toFixed(1),
    ...overrides,
  };
}

function mockCtx() {
  const strokes = [], fills = [], texts = [];
  let strokeStyle = '', fillStyle = '';
  return {
    strokes, fills, texts,
    get strokeStyle() { return strokeStyle; }, set strokeStyle(v) { strokeStyle = v; },
    get fillStyle() { return fillStyle; }, set fillStyle(v) { fillStyle = v; },
    lineWidth: 1, font: '', textAlign: 'left', textBaseline: 'middle', globalAlpha: 1,
    save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, moveTo() {}, lineTo() {}, closePath() {},
    arc() {}, arcTo() {}, roundRect() {}, setLineDash() {},
    stroke() { strokes.push(strokeStyle); },
    fill() { fills.push(fillStyle); },
    fillText(t) { texts.push(t); },
    measureText: t => ({ width: String(t).length * 6 }),
  };
}

test('alertLineSpecs filters visibility, status, expiry, symbol and maps all alert types', () => {
  const ch = fakeChart();
  const items = [
    { id: 'p1', kind: 'price', root: 'NQ', level: 30050, op: 'above', status: 'on', showLine: true, decimals: 2 },
    { id: 'p2', kind: 'price', root: 'NQ', level: 29950, op: 'below', status: 'paused', showLine: true, decimals: 2 },
    { id: 'p3', kind: 'price', root: 'NQ', level: 30010, op: 'cross', status: 'on', showLine: false, decimals: 2 },
    { id: 'p4', kind: 'price', root: 'NQ', level: 30020, op: 'cross', status: 'done', showLine: true, decimals: 2 },
    { id: 'p5', kind: 'price', root: 'GC', level: 4100, op: 'cross', status: 'on', showLine: true, decimals: 1 },
    { id: 'pct1', kind: 'pct', root: 'NQ', op: 'above', pct: 0.1, bars: 2, tf: 300, status: 'on', showLine: true },
    { id: 'ind1', kind: 'indicator', root: 'NQ', op: 'above', tf: 300, status: 'on', showLine: true, lhs: { source: 'indicator', indId: 'rsi', plotId: 'rsi' }, rhs: { source: 'value', value: 70 } },
    { id: 'drw1', kind: 'drawing', root: 'NQ', op: 'cross', status: 'on', showLine: true, drawing: { type: 'trend', name: 'Trend', pts: [{ t: 1000, p: 29980 }, { t: 2000, p: 30000 }], extend: true } },
  ];

  // Global showLines = false returns empty
  assert.deepEqual(alertLineSpecs(ch, items, { showLines: false }), []);

  const specs = alertLineSpecs(ch, items, { showLines: true, now: 3000 });
  const byId = Object.fromEntries(specs.map(s => [s.id, s]));
  assert.equal(Object.keys(byId).length, 5, 'p1, p2, pct1:up, ind1, drw1');
  assert.equal(byId.p1.value, 30050);
  assert.equal(byId.p1.active, true);
  assert.equal(byId.p2.active, false);
  assert.equal(byId['pct1:up'].value, 30030); // bars[0].c=30000 * 1.001 = 30030
  assert.equal(byId.ind1.paneId, 'ind:1');
  assert.equal(byId.ind1.value, 70);
  assert.equal(byId.drw1.value, 30020); // trend (1000,29980)->(2000,30000) at t=3000 => 30020
});

test('drawAlertLines and drawAlertAxisTags adapt to dark and light theme colours from T', () => {
  const ch = fakeChart();
  const specs = alertLineSpecs(ch, [
    { id: 'p1', kind: 'price', root: 'NQ', level: 30050, op: 'above', status: 'on', showLine: true, decimals: 2 },
  ]);

  applyTheme('dark', null);
  const darkCtx = mockCtx();
  drawAlertLines(ch, darkCtx, ch.panes[0], specs);
  drawAlertAxisTags(ch, darkCtx, specs);
  assert.ok(darkCtx.strokes.includes(T.up), 'uses dark T.up');
  assert.ok(darkCtx.fills.includes(T.bg), 'uses dark T.bg');
  assert.ok(darkCtx.texts.includes('30050.00'));

  applyTheme('light', null);
  const lightCtx = mockCtx();
  drawAlertLines(ch, lightCtx, ch.panes[0], specs);
  drawAlertAxisTags(ch, lightCtx, specs);
  assert.ok(lightCtx.strokes.includes(T.up), 'uses light T.up');
  assert.notEqual(T.up, '#cc7c5e', 'light T.up differs from dark');
  assert.ok(lightCtx.fills.includes('#ffffff'), 'uses light T.bg');

  // Restore dark theme default
  applyTheme('dark', null);
});
