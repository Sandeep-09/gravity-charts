import test from 'node:test';
import assert from 'node:assert/strict';

// Import the real chart without starting browser network work in the test process.
const original = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket, location: globalThis.location, setTimeout: globalThis.setTimeout };
globalThis.location = { protocol: 'http:', host: 'chart.test' };
globalThis.WebSocket = class { readyState = 0; };
globalThis.fetch = () => new Promise(() => {});
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null } });
globalThis.setTimeout = (fn, ms, ...args) => original.setTimeout(fn, ms, ...args).unref();
const { Chart } = await import('../chart.js');
Object.assign(globalThis, original);

class CanvasPath { rect(...args) { (this.rects ||= []).push(args); } }
globalThis.Path2D = CanvasPath;

function chart({spacing = 20, bars, auto = true, type = 'footprint', zoomBehavior = 'Auto candles'} = {}) {
  const ch = Object.create(Chart.prototype), rectangles = [], texts = [], fills = [], priceCalls = [];
  const ctx = new Proxy({ fillRect: (...args) => rectangles.push(args), fillText: (...args) => texts.push(args), fill: p => fills.push(p) }, { get: (o, k) => k in o ? o[k] : () => {} });
  const rows = bars || [{ t: 0, o: 100, h: 103, l: 99, c: 102, v: 20, bv: 12, sv: 8, fp: [[100, 8, 12]] }];
  Object.assign(ch, {
    W: 600, H: 500, dpr: 1, ctx, spacing, ro: 1,
    s: { root: 'NIFTY', type, tf: 60, volume: true, studyInputs: { footprint: { rowTicks: 1, zoomBehavior } } },
    sym: { meta: { symbol: 'NIFTYV6', root: 'NIFTY', tick: 1, decimals: 2 } },
    series: { bars: rows }, panes: [{ kind: 'main', top: 0, h: 400, lo: 95, hi: 110, auto }],
    inds: { hidesPrice: () => false, hidesVolumeBars: () => false, viewChanged() {}, overlayRange: () => null, drawOverlays() {} },
    legend: { updateThrottled() {} }, sessionProfile: { update() {} }, lvnLayer: { update() {} },
    drawings: { draw() {} }, app: {},
    visRange: () => [0, rows.length - 1], clampView() {}, legendBottom: () => 40,
    drawGrid() {}, drawSessionMarks() {}, drawLastLine() {}, drawPriceAxes() {}, drawTimeAxis() {}, drawFrameLines() {},
    studyVis: id => id === 'footprint' && ch.s.type === 'footprint' && !ch.s.studyHidden?.footprint,
  });
  ch.drawPrice = (...args) => { priceCalls.push(args.slice(2)); return Chart.prototype.drawPrice.apply(ch, args); };
  return { ch, rectangles, texts, fills, priceCalls };
}

test('zoomed-out Auto draws ordinary candles while keeping the saved footprint chart', () => {
  const { ch, priceCalls } = chart();
  const before = structuredClone(ch.s), position = ch.ro;
  ch.drawMain();
  assert.equal(priceCalls.length, 1, 'Auto must use the normal candle renderer, not compact cells');
  assert.equal(ch.footprintView(), 'candles');
  assert.deepEqual(ch.s, before);
  assert.equal(ch.ro, position);
});

test('Auto returns to candles when the visible history has no recorded order flow', () => {
  const { ch, priceCalls, texts } = chart({ spacing: 100, bars: [
    { t: 0, o: 100, h: 103, l: 99, c: 102, v: 20, bv: 0, sv: 0, flowCoverage: 'unavailable', fp: [] },
  ] });
  ch.drawMain();
  assert.equal(priceCalls.length, 1, 'OHLCV-only history uses ordinary candles even at close zoom');
  assert.equal(ch.footprintView(), 'candles');
  assert.deepEqual(texts, []);
});

test('mixed history keeps unavailable bars as full OHLC candles beside real footprints', () => {
  const { ch, priceCalls, texts } = chart({ spacing: 100, bars: [
    { t: 0, o: 100, h: 103, l: 99, c: 102, v: 20, bv: 12, sv: 8, fp: [[100, 8, 12]] },
    { t: 60000, o: 100, h: 104, l: 98, c: 101, v: 80, bv: 0, sv: 0, flowCoverage: 'unavailable', fp: [[100, 999, 999]] },
  ] });
  ch.drawMain();
  assert.equal(ch.footprintView(), 'footprint');
  assert.deepEqual(priceCalls, [[1, 1, 'candles']], 'only unavailable bar uses the full candle renderer');
  assert.ok(texts.some(([value]) => value === '8'), 'recorded bid volume remains visible');
  assert.ok(!texts.some(([value]) => String(value).includes('999')), 'unavailable flow cannot leak cached rows');
});

test('horizontal and vertical zoom retain separate entry and exit boundaries', () => {
  const { ch } = chart({ spacing: 72, auto: false });
  const p = ch.panes[0]; p.lo = 95; p.hi = 135; // 10 CSS px / fixed price row
  ch.drawMain(); assert.equal(ch.footprintView(), 'footprint');
  ch.spacing = 66; ch.drawMain(); assert.equal(ch.footprintView(), 'footprint');
  p.hi = 145; ch.drawMain(); assert.equal(ch.footprintView(), 'footprint'); // 8 px
  p.hi = 146; ch.drawMain(); assert.equal(ch.footprintView(), 'candles');
  ch.spacing = 100; p.hi = 139; ch.drawMain(); assert.equal(ch.footprintView(), 'candles'); // <10 px
  p.hi = 135; ch.drawMain(); assert.equal(ch.footprintView(), 'footprint');
  ch.spacing = 59; ch.drawMain(); assert.equal(ch.footprintView(), 'candles');
  assert.equal(ch.s.studyInputs.footprint.rowTicks, 1);
  assert.equal(ch.s.type, 'footprint');
});

test('Auto mode is stable on repeated autoscaled frames', () => {
  const { ch } = chart({ spacing: 100 });
  ch.drawMain();
  const view = ch.footprintView(), { lo, hi } = ch.panes[0];
  assert.equal(view, 'footprint');
  for (let i = 0; i < 20; i++) {
    ch.drawMain();
    assert.equal(ch.footprintView(), view);
    assert.equal(ch.panes[0].lo, lo);
    assert.equal(ch.panes[0].hi, hi);
  }
});

test('Always footprint preserves compact cells at overview zoom', () => {
  const { ch, priceCalls } = chart({ spacing: 20, zoomBehavior: 'Always footprint' });
  ch.drawMain();
  assert.equal(ch.footprintView(), 'compact');
  assert.equal(priceCalls.length, 0);
  assert.equal(ch._fpHint, true);
});

test('TPO ownership and explicit non-footprint chart types bypass adaptive rendering', () => {
  const { ch, priceCalls } = chart({ spacing: 100 });
  ch.inds.hidesPrice = () => true;
  ch.drawMain();
  assert.equal(ch.footprintView(), 'off');
  assert.equal(priceCalls.length, 0);
  ch.inds.hidesPrice = () => false;
  ch.s.type = 'candles'; ch.drawMain();
  assert.equal(ch.footprintView(), 'off');
  assert.equal(priceCalls.length, 1);
  assert.equal(ch.s.type, 'candles');
});

test('Auto candles do not force footprint magnet snapping', () => {
  const { ch } = chart({ spacing: 20 });
  let snaps = 0;
  ch.octx = ch.ctx; ch.ctx.measureText = () => ({ width: 40 });
  ch.mouse = { x: 100, y: 200 }; ch.app.tz = 'UTC'; ch.app.magnet = false;
  ch.drawHoverTip = () => {};
  ch.drawings.drawPreview = () => {};
  ch.drawings.snapPrice = () => { snaps++; return null; };
  ch.drawMain(); ch.drawOverlay();
  assert.equal(snaps, 0, 'ordinary Auto candles obey the explicit magnet preference');
  ch.app.magnet = true; ch.drawOverlay();
  assert.equal(snaps, 1, 'explicit magnet stays enabled in candle view');
  ch.app.magnet = false; ch.spacing = 100; ch.drawMain(); ch.drawOverlay();
  assert.equal(snaps, 2, 'readable footprints retain their own snapping behavior');
});

test('trade interval projections stay finite and interpolate real slots', () => {
  const { ch } = chart({bars: [{t:1000}, {t:1400}, {t:2700}]});
  for (const tf of ['tick:100', 'range:10']) {
    ch.s.tf = tf;
    assert.equal(ch.timeAtIdx(.5), 1200);
    assert.equal(ch.idxAtTime(2050), 1.5);
    assert.ok(Number.isFinite(ch.timeAtIdx(5)) && ch.tfms > 0);
    ch.s.keepRange = true;
    ch.keepRangeFor(60);
    assert.equal(ch.spacing, 20);
  }
  ch.series.bars = [{t:1000}];
  assert.ok(ch.tfms > 0);
});
