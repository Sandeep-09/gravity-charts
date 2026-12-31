// Shapes anchored by time (t / t2) must land where the same shape anchored by bar index lands.
import test from 'node:test';
import assert from 'node:assert/strict';

const original = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket, location: globalThis.location, setTimeout: globalThis.setTimeout };
globalThis.location = { protocol: 'http:', host: 'chart.test' };
globalThis.WebSocket = class { readyState = 0; };
globalThis.fetch = () => new Promise(() => {});
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null } });
globalThis.setTimeout = (fn, ms, ...args) => original.setTimeout(fn, ms, ...args).unref();
const { Chart } = await import('../chart.js');
const { IndicatorSet } = await import('../indicators.js');
Object.assign(globalThis, original);

const TF = 60000, N = 40, T0 = 1_792_587_600_000;
// a session gap after bar 19, so time and index are not proportional
const bars = Array.from({ length: N }, (_, i) => ({ t: T0 + (i + (i > 19 ? 500 : 0)) * TF }));

function draw(shape, ro = 0) {
  const ch = Object.create(Chart.prototype);
  Object.assign(ch, { series: { bars, tfms: TF }, spacing: 10, ro, s: { root: 'NQ', tf: 60 } });
  Object.defineProperty(ch, 'plotW', { value: 200 });
  const calls = [];
  const ctx = new Proxy({ measureText: (s) => ({ width: s.length * 6 }) }, {
    get: (o, k) => (k in o ? o[k] : (...a) => { calls.push([k, ...a]); }), set: () => true,
  });
  const pane = { kind: 'main', top: 0, h: 100, lo: 0, hi: 100 };
  const host = Object.create(IndicatorSet.prototype); host.ch = ch;
  const [a, b] = ch.visRange(), hits = [];
  host.drawShape(ctx, pane, shape, a, b, hits);
  return { ch, calls, hits, a, b };
}
const geometry = (r) => r.calls.filter(([k]) => ['moveTo', 'lineTo', 'arc', 'rect', 'arcTo', 'fillText', 'fillRect'].includes(k));

test('the fixture shows a window with bars off screen on both sides', () => {
  const { a, b } = draw({ kind: 'circle', i: 25, price: 50 }, -5);
  assert.ok(a > 5 && b < N - 1, `${a}..${b}`);
});

for (const kind of ['label', 'circle', 'square', 'triangle-up', 'triangle-down']) {
  test(`${kind}: time anchor draws exactly where the index anchor does`, () => {
    for (const i of [22, 25, 30]) {
      const base = { kind, price: 50, text: 'x', tooltip: 'tip' };
      const byIndex = draw({ ...base, i }, -5), byTime = draw({ ...base, t: bars[i].t }, -5);
      assert.ok(geometry(byIndex).length);
      assert.deepEqual(geometry(byTime), geometry(byIndex));
      assert.deepEqual(byTime.hits, byIndex.hits);
    }
  });
}

test('line: time anchors draw exactly where index anchors do, including across a session gap', () => {
  for (const [i, i2] of [[22, 30], [15, 25]]) {
    const base = { kind: 'line', price: 40, price2: 60 };
    assert.deepEqual(geometry(draw({ ...base, t: bars[i].t, t2: bars[i2].t }, -5)), geometry(draw({ ...base, i, i2 }, -5)));
  }
});

test('line: a segment entirely off screen stays outside the plot; a crossing one is drawn through it', () => {
  const xs = (r) => geometry(r).map((c) => c[1]);
  assert.ok(xs(draw({ kind: 'line', t: bars[0].t, t2: bars[5].t, price: 1, price2: 1 })).every((x) => x < 0));
  const right = draw({ kind: 'line', t: bars[37].t, t2: bars[39].t, price: 1, price2: 1 }, -15);
  assert.ok(xs(right).every((x) => x > 200));
  const [x1, x2] = xs(draw({ kind: 'line', t: bars[0].t, t2: bars[39].t, price: 1, price2: 1 }));
  assert.ok(x1 < 0 && x2 > 0 && x2 <= 200);
});

test('rect: covers its first through last bar in full', () => {
  const r = draw({ kind: 'rect', t: bars[24].t, t2: bars[28].t, price: 60, price2: 40 }, -5);
  const [, x, y, w, h] = r.calls.find(([k]) => k === 'fillRect');
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);
  near(x, r.ch.xAt(24) - 5); near(x + w, r.ch.xAt(28) + 5);
  near(y, 40); near(h, 20);
});

test('rect: off-screen zones are culled, partly visible ones are cut at the plot edges', () => {
  const zone = { kind: 'rect', price: 60, price2: 40, tooltip: 'z' };
  for (const [s, ro] of [[{ t: bars[0].t, t2: bars[5].t }, 0], [{ t: bars[37].t, t2: bars[39].t }, -15]]) {
    const r = draw({ ...zone, ...s }, ro);
    assert.deepEqual(r.calls, []); assert.deepEqual(r.hits, []);
  }
  const wide = draw({ ...zone, t: bars[0].t, t2: bars[39].t }, -5).calls.find(([k]) => k === 'fillRect');
  assert.deepEqual([wide[1], wide[3]], [0, 200]);
  const open = draw({ ...zone, t: bars[39].t, t2: null }, 5);
  const [, x, , w] = open.calls.find(([k]) => k === 'fillRect');
  assert.equal(x + w, 200);
  assert.deepEqual(draw({ ...zone, price: 300, price2: 200, t: bars[25].t, t2: null }, -5).calls, []);
});
