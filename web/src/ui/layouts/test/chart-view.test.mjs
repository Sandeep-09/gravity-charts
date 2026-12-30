import test from 'node:test';
import assert from 'node:assert/strict';
import './browser-stubs.mjs';
const { LayoutChart } = await import('../chart-view.js');
const { Chart } = await import('../../../chart/chart.js');

const MIN = 60000, OPEN = Date.UTC(2026, 9, 23, 13, 30); // 9:30 in New York
const make = (s, bars) => Object.assign(Object.create(LayoutChart.prototype), { s: { root: 'NQ', tf: 300, ...s }, series: { bars }, spacing: 10, W: 480, H: 330, ro: 0, app: { state: {}, tz: 'UTC' } });
const five = (from, n) => Array.from({ length: n }, (_, i) => ({ t: from + i * 5 * MIN }));
const record = (names, fn) => { const seen = [], real = {}; for (const n of names) { real[n] = Chart.prototype[n]; Chart.prototype[n] = function (...a) { seen.push([n, ...a.slice(0, 1)]); }; } try { fn(seen); } finally { Object.assign(Chart.prototype, real); } };

test('an old chart uses the loaded candles themselves', () => {
  const bars = five(OPEN - 30 * MIN, 12), ch = make({}, bars);
  assert.equal(ch.bars, bars); assert.equal(ch.regular, false);
});
test('regular hours keep 9:30 to 16:00 and follow new, replaced and older candles', () => {
  const bars = five(OPEN - 30 * MIN, 12), ch = make({ hours: 'rth' }, bars); // 9:00 ... 9:55
  assert.equal(ch.bars.length, 6); assert.equal(ch.bars[0].t, OPEN); assert.equal(ch.bars, ch.bars, 'kept between reads');
  bars.push({ t: OPEN + 30 * MIN }); assert.equal(ch.bars.length, 7);
  const fresh = { t: OPEN + 30 * MIN, c: 1 }; bars[12] = fresh; assert.equal(ch.bars.at(-1), fresh);
  ch.series.bars = [...five(OPEN - 1440 * MIN, 3), ...bars]; assert.equal(ch.bars.length, 10);
  ch.s.root = 'NIFTY'; assert.equal(ch.bars.length, 16, 'NSE has no separate session');
});
test('only candles this chart shows count as new', () => record(['onLive'], seen => {
  const bars = five(OPEN + 375 * MIN, 2), ch = make({ hours: 'rth' }, bars); // 15:45 and 15:50
  ch._lastBar = ch.bars.at(-1).t;
  bars.push({ t: OPEN + 385 * MIN }); ch.onLive(1); // 15:55 is shown
  bars.push({ t: OPEN + 390 * MIN }); ch.onLive(1); // 16:00 is not
  ch.onLive(true);
  assert.deepEqual(seen, [['onLive', 1], ['onLive', 0], ['onLive', true]]);
}));
test('grid and line options; without them everything draws as before', () => record(['drawGrid', 'drawLastLine', 'drawSessionMarks'], seen => {
  const all = s => { seen.length = 0; const ch = make(s, []); ch.idxAtX = () => 0; ch.timeStep = () => 3600000; const ctx = {}; ch.drawGrid(ctx, {}); ch.drawLastLine(ctx, {}); ch.drawSessionMarks(ctx, 0, -1); return seen.map(x => x[0]); };
  assert.deepEqual(all({ grid: true }), ['drawGrid', 'drawLastLine', 'drawSessionMarks']);
  assert.deepEqual(all({ grid: true, gridMode: 'v', lastLine: false, sessionBreaks: false }), []);
}));
test('light mode waits between live redraws but not while the chart is being moved', () => record(['frame'], seen => {
  const ch = make({}, []); ch.app.state.lightMode = true; ch.invalidateOverlay = () => {};
  const paint = () => { ch.dirtyMain = true; seen.length = 0; Chart.prototype.frame = function () { seen.push(this.dirtyMain); }; ch.frame(); };
  paint(); assert.deepEqual(seen, [true]);
  paint(); assert.deepEqual(seen, [false], 'the crosshair only'); assert.equal(ch.dirtyMain, true, 'the redraw is still due');
  ch._touched = performance.now(); paint(); assert.deepEqual(seen, [true]);
  clearTimeout(ch._lightTimer);
}));
