import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

const T0 = 1_792_587_600_000, TF = 60000;
mock.timers.enable({ apis: ['setTimeout', 'Date'], now: T0 + 60 * TF });
globalThis.location = { protocol: 'http:', host: 'chart.test' };
globalThis.WebSocket = class { readyState = 0; };
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null, setItem() {} } });
const heatRequests = [];
globalThis.fetch = (url) => {
  const u = new URL(url, 'http://chart.test');
  if (u.pathname !== '/api/heatmap') return new Promise(() => {});
  const q = Object.fromEntries(u.searchParams);
  return new Promise((resolve, reject) => heatRequests.push({
    q, reply: (body) => resolve({ ok: true, json: async () => body }), fail: () => reject(new Error('offline')),
  }));
};
// Canvas stand-in that keeps real pixels, so colours can be read back.
globalThis.document = { createElement: () => {
  const cv = { width: 0, height: 0 };
  cv.getContext = () => ({
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    putImageData(id, x, y) {
      cv.px ||= new Uint8ClampedArray(cv.width * cv.height * 4);
      for (let r = 0; r < id.height; r++) cv.px.set(id.data.subarray(r * id.width * 4, (r + 1) * id.width * 4), ((y + r) * cv.width + x) * 4);
    },
    drawImage(src) {
      cv.px ||= new Uint8ClampedArray(cv.width * cv.height * 4);
      for (let r = 0; r < src.height; r++) cv.px.set(src.px.subarray(r * src.width * 4, (r + 1) * src.width * 4), r * cv.width * 4);
    },
  });
  return cv;
} };
const { HeatLayer } = await import('../heatmap.js');
const flush = () => new Promise((r) => setImmediate(r));
const warn = console.warn;

function chart(over = {}) {
  const bars = Array.from({ length: 20 }, (_, i) => ({ t: T0 + (i + (i >= 10 ? 5 : 0)) * TF }));
  const ch = {
    bars, tick: 0.25, tfms: TF, spacing: 10, s: { root: 'NQ', tf: 60, type: 'candles', studyInputs: {} }, invalidated: 0,
    xAt: (i) => i * 10 + 5, y: (p, v) => (110 - v) * 10, vAtY: (p, y) => 110 - y / 10,
    lastInView: () => false, lastPrice: () => 100, studyVis: () => true, invalidate() { this.invalidated++; }, updateLoading() {}, ...over,
  };
  return { ch, heat: new HeatLayer(ch) };
}
const PANE = { top: 0, h: 200 };
function ctx() {
  const images = [];
  return { images, drawImage: (...a) => images.push(a.slice(1)), beginPath() {}, stroke() {}, moveTo() {}, lineTo() {} };
}
const alphaAt = (img, col, pt) => img.canvas.px[((img.hi - pt) * img.W + col) * 4 + 3];
const Q = { res: 10000, from: T0, to: T0 + 100000, lo: 390, hi: 410 };
// 99 ordinary sizes and one wall
const wallCols = () => [{ t: T0 + 20000, b: [[399, 5], [398, 500]], a: [[401, 6], [402, 5]] }, ...Array.from({ length: 30 }, (_, k) => ({ t: T0 + 30000 + (k % 5) * 10000, b: [[399 - (k % 3), 4 + (k % 3)]], a: [[401 + (k % 3), 5]] }))];

test('resolution: at least two pixels per column, never finer than 1 s or coarser than a bar', () => {
  const { ch, heat } = chart();
  const at = (tfms, spacing) => { ch.tfms = tfms; ch.spacing = spacing; return heat.pickRes(); };
  assert.equal(at(60000, 10), 15000);
  assert.equal(at(60000, 1), 60000);
  assert.equal(at(1000, 50), 1000);
  assert.equal(at(3600000, 10), 900000);
});

test('build: only the wall is coloured, at its own time and price; best bid/ask are recorded', () => {
  const { heat } = chart();
  heat.build({ symbol: 'NQZ6', res: 10000, cols: wallCols() }, Q);
  const img = heat.img;
  assert.ok(alphaAt(img, 2, 398) > 0);
  assert.equal(alphaAt(img, 2, 399), 0);
  assert.equal(alphaAt(img, 3, 398), 0);
  assert.deepEqual([img.bestB[2], img.bestA[2]], [399, 401]);
  assert.ok(Number.isNaN(img.bestB[0]));
  assert.equal(img.cols, 8);
  assert.equal(img.tEnd, T0 + 80000);
});

test('build: an empty answer, columns outside the window and rows outside the range are harmless', () => {
  const { heat } = chart();
  heat.build({ symbol: 'NQZ6' }, Q);
  assert.equal(heat.img.cols, 0);
  heat.build({ symbol: 'NQZ6', res: 10000, cols: [{ t: T0 - 50000, b: [[399, 9]], a: [] }, { t: T0 + 10000, b: [[100, 900]], a: [[900, 900]] }] }, Q);
  assert.equal(heat.img.cols, 2);
  assert.ok(heat.img.canvas.px.every((v) => v === 0));
});

test('live columns: sizes keep the peak within a column, best prices follow the latest frame', () => {
  const { ch, heat } = chart();
  heat.onLive({ t: T0, b: [[399, 1]], a: [] }); // before any image: ignored
  heat.build({ symbol: 'NQZ6', res: 10000, cols: wallCols() }, Q);
  heat.onLive({ t: T0 + 91000, b: [[398, 600], [397, 1]], a: [[401, 2]] });
  heat.onLive({ t: T0 + 95000, b: [[397, 1]], a: [[400, 2]] });
  const img = heat.img;
  assert.ok(alphaAt(img, 9, 398) > 0, 'the wall seen earlier in the column stays');
  assert.deepEqual([img.bestB[9], img.bestA[9], img.cols, img.tEnd], [397, 400, 10, T0 + 100000]);
  assert.equal(ch.invalidated, 2);
  heat.onLive({ t: T0 - 1, b: [[398, 600]], a: [] });
  assert.equal(img.cols, 10);
});

test('live columns past the spare area grow the image and keep its history; far jumps wait for a refetch', () => {
  const { heat } = chart();
  heat.build({ symbol: 'NQZ6', res: 10000, cols: wallCols() }, Q);
  const img = heat.img, W = img.W;
  heat.onLive({ t: T0 + (W + 1) * 10000, b: [[398, 600]], a: [] });
  assert.equal(img.W, W + 400);
  assert.ok(alphaAt(img, 2, 398) > 0);
  assert.ok(alphaAt(img, W + 1, 398) > 0);
  assert.equal(img.bestB[2], 399);
  heat.onLive({ t: T0 + (img.W + 401) * 10000, b: [[398, 600]], a: [] });
  assert.equal(img.W, W + 400);
});

test('draw: requests padded data once, then draws one slice per contiguous run of bars', async () => {
  const { ch, heat } = chart();
  heatRequests.length = 0;
  heat.draw(ctx(), PANE, 0, 19);
  heat.draw(ctx(), PANE, 0, 19);
  mock.timers.tick(1);
  assert.equal(heatRequests.length, 1);
  const { q, reply } = heatRequests[0];
  assert.equal(q.symbol, 'NQ'); assert.equal(q.res, '15000');
  assert.ok(+q.from <= ch.bars[0].t && +q.to >= ch.bars[19].t + TF);
  assert.ok(+q.lo < 360 && +q.hi > 440, 'rows are padded beyond the visible 360..440');
  const cols = Array.from({ length: 100 }, (_, k) => ({ t: T0 + k * 15000, b: [[399, 5]], a: [[401, 5]] }));
  reply({ symbol: 'NQZ6', res: 15000, cols });
  await flush();
  assert.equal(ch.invalidated, 1);
  const c = ctx(); heat.draw(c, PANE, 0, 19);
  assert.equal(c.images.length, 2);
  const [first, second] = c.images;
  assert.deepEqual([first[4], first[6]], [0, 100]);   // bars 0-9 -> x 0..100
  assert.deepEqual([second[4], second[6]], [100, 100]); // bars 10-19, after the gap
  assert.equal(second[0] - first[0], 15 * 4);           // 15 minutes later in the image
  mock.timers.tick(1000);
  assert.equal(heatRequests.length, 1, 'covered views do not refetch');
});

test('a failed request is retried with a growing delay', async (t) => {
  console.warn = () => {}; t.after(() => { console.warn = warn; });
  const { heat } = chart();
  heatRequests.length = 0;
  heat.draw(ctx(), PANE, 0, 19); mock.timers.tick(1);
  heatRequests[0].fail(); await flush();
  mock.timers.tick(999); assert.equal(heatRequests.length, 1);
  mock.timers.tick(1); assert.equal(heatRequests.length, 2);
  assert.deepEqual(heatRequests[1].q, heatRequests[0].q);
  heatRequests[1].fail(); await flush();
  mock.timers.tick(1999); assert.equal(heatRequests.length, 2);
  mock.timers.tick(1); assert.equal(heatRequests.length, 3);
  heatRequests[2].reply({ symbol: 'NQZ6', res: 15000, cols: [] }); await flush();
  assert.ok(heat.img);
});

test('after a symbol change the old answer, or its failure, does not disturb the new request', async (t) => {
  console.warn = () => {}; t.after(() => { console.warn = warn; });
  for (const settle of ['reply', 'fail']) {
    const { ch, heat } = chart();
    heatRequests.length = 0;
    heat.draw(ctx(), PANE, 0, 19); mock.timers.tick(1);
    heat.reset(); ch.s.root = 'GC';
    heat.draw(ctx(), PANE, 0, 19); mock.timers.tick(1);
    assert.deepEqual(heatRequests.map((r) => r.q.symbol), ['NQ', 'GC']);
    heatRequests[0][settle]({ symbol: 'NQZ6', res: 15000, cols: [] }); await flush();
    assert.equal(heat.img, null);
    assert.equal(heat.inflight, true, `${settle}: the GC request is still running`);
    assert.equal(heat.pending, null, `${settle}: the NQ query is not queued again`);
    heatRequests[1].reply({ symbol: 'GCZ6', res: 15000, cols: [] }); await flush();
    assert.ok(heat.img);
    assert.equal(heat.inflight, false);
  }
});
