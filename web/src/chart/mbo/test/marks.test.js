import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesAlert, absorptionZones } from '../rules.js';
import { zoneHistory } from '../index.js';
import { defaults, visible, capability, describe, drawMarks, drawTooltip } from '../marks.js';
import { applyTheme, T } from '../../theme.js';

const bar = { t: 0, h: 25.5, l: 25, fp: [[100, 100, 25], [102, 30, 120]] };
const columns = [15, 3, 20].map((v, i) => ({ t: i * 1000, b: [[100, v]], a: [[102, 10]] }));
const params = { end: 3000, asOf: 3000, tick: .25 };
const ice = { k: 'iceberg', side: -1, pt: 100, t: 1, t2: 20, conf: .7,
  status: 'confirmed', size: 90, refills: 3, shown: 25, hidden: 65 };
const exact = { mode: 'exact' };

test('80% sell and buy shares at the two-tick boundary, bid refills and ask holds', () => {
  const result = absorptionZones(bar, columns, params);
  assert.deepEqual(result.map(z => [z.pt, z.side, z.size, z.start, z.finish, z.estimate]),
    [[100, 1, 100, 15, 20, true], [102, -1, 120, 10, 10, true]]);
});

test('low volume, balanced flow, excess movement, depleted or absent queue give no signal', () => {
  for (const fp of [[[100, 99, 0]], [[100, 100, 26]], [[101, 200, 0]], []]) {
    assert.deepEqual(absorptionZones({ ...bar, fp }, columns, params), []);
  }
  assert.deepEqual(absorptionZones({ ...bar, h: 25.75 }, columns, params), []);
  assert.deepEqual(absorptionZones(bar, [...columns.slice(0, 2),
    { t: 2000, b: [[100, 14]], a: [] }], params), []);
});

test('open, partial and gapped windows are blank, future data ignored', () => {
  for (const samples of [[], columns.slice(1), [columns[0], columns[2]], columns.slice(0, 2)]) {
    assert.deepEqual(absorptionZones(bar, samples, params), []);
  }
  assert.deepEqual(absorptionZones(bar, columns, { ...params, asOf: 2999 }), []);
  assert.equal(absorptionZones(bar, [...columns, { t: 3000 }], params).length, 2);
});

test('closed zones are frozen even on late corrections', () => {
  const history = zoneHistory();
  columns.forEach(c => history.add(c));
  history.finish(bar, 3000, 3000, .25);
  history.add({ t: 2000 });
  history.finish({ ...bar, fp: [] }, 3000, 4000, .25);
  assert.equal(history.between(0, 3000).length, 2);
});

test('alerts apply inclusive kind-specific thresholds and exclude estimates on request', () => {
  assert.ok(matchesAlert(ice, { k: 'iceberg', status: 'confirmed', minConf: .7, minRefills: 3, side: -1 }));
  assert.ok(!matchesAlert(ice, { side: 1 }));
  assert.ok(!matchesAlert(ice, { minPrices: 1 }));
  assert.ok(!matchesAlert({ k: 'sweep', prices: 3, estimate: true }, { exactOnly: true }));
  assert.ok(matchesAlert({ k: 'order', iceberg: 15 }, { minIceberg: 15 }));
  assert.ok(matchesAlert({ k: 'absorption', size: 120 }, { minSize: 120 }));
});

test('default off, confidence and order size filters, estimate restrictions and tooltip', () => {
  const opts = { ...defaults, icebergs: 'dots', orders: true };
  assert.ok(!visible(ice, defaults, exact));
  assert.ok(visible(ice, opts, exact));
  assert.ok(!visible({ ...ice, conf: .69 }, opts, exact));
  assert.ok(!visible({ k: 'order', size: 49 }, opts, exact));
  assert.ok(visible({ k: 'order', size: 50 }, opts, exact));
  assert.ok(!visible({ k: 'order', size: 50 }, opts, { mode: 'estimate' }));
  assert.ok(capability('sweeps', { mode: 'unavailable' }).disabled);
  assert.deepEqual(describe(ice), ['Ask iceberg · confirmed', '3 refills · 25 shown · ≥65 hidden',
    '90 traded · 70% confidence']);
});

test('theme-aware strokes, tick endpoints, badges and 1/4 iceberg sector', () => {
  const events = [ice, { ...ice, status: 'likely' }, { ...ice, status: 'possible' },
    { k: 'sweep', t: 25, t2: 27, pt: 105, pt2: 109, size: 80, prices: 5 },
    { k: 'order', t: 30, t2: 32, vwapPt: 101, size: 100, ordinary: 75, iceberg: 25 }];
  const view = { top: 0, width: 500, height: 300, x: t => t * 2, y: pt => 300 - pt * 2, price: String };
  for (const theme of ['light', 'dark']) {
    applyTheme(theme);
    const calls = [];
    const ctx = new Proxy({ measureText: () => ({ width: 22 }) }, {
      get: (obj, key) => obj[key] ?? ((...args) => calls.push([key, ...args, obj.fillStyle])),
    });
    const hits = drawMarks(ctx, view, { ...exact, events },
      { ...defaults, icebergs: 'count', orders: true, sweeps: true, badge: true });
    assert.equal(hits.length, 5);
    assert.deepEqual(calls.filter(c => c[0] === 'setLineDash').map(c => c[1]),
      [[], [], [6, 3], [], [2, 3], []]);
    assert.ok(calls.some(([op,x,y]) => op === 'lineTo' && x === 54 && y === 82));
    assert.ok(calls.some(([op,text,x]) => op === 'fillText' && text === '100' && x === 505));
    const wedge = calls.filter(c => c[0] === 'arc').at(-1);
    assert.deepEqual(wedge.slice(4), [-Math.PI / 2, 0, T.line4]);
  }
});

test('tooltip ignores pointer coordinates outside the plot bounds', () => {
  const hits = [{ left: -5, right: 50, low: -5, high: 30, event: { k: 'sweep', side: 1, size: 10, prices: 2 } }];
  for (const mouse of [{ x: -2, y: 15 }, { x: 201, y: 15 }, { x: 10, y: -1 }, { x: 10, y: 201 }]) {
    const calls = [];
    const ctx = new Proxy({ measureText: () => ({ width: 22 }) }, {
      get: (obj, key) => obj[key] ?? ((...args) => calls.push([key, ...args])),
    });
    drawTooltip(ctx, hits, mouse, 200, 200);
    assert.equal(calls.length, 0);
  }
});

test('sweep labels never overlap, the largest win, and every sweep can still be hovered', async () => {
  const { placeLabels, LABEL_H } = await import('../marks.js');
  const events = Array.from({ length: 400 }, (_, i) => ({ k: 'sweep', id: i, side: i % 2 ? 1 : -1, t: i, t2: i, pt: 100 + (i * 7) % 40, pt2: 103 + (i * 7) % 40, size: 5 + (i * 13) % 97, prices: 3 }));
  const labels = [], ctx = new Proxy({ measureText: s => ({ width: s.length * 7 }) }, {
    get: (obj, key) => obj[key] ?? ((...args) => { if (key === 'fillText') labels.push({ text: args[0], x: args[1] - 4, y: args[2], w: args[0].length * 7 + 8 }); }) });
  const view = { top: 0, width: 800, height: 300, x: t => t * 2, y: pt => 300 - pt * 2, price: String };
  const hits = drawMarks(ctx, view, { ...exact, events }, { ...defaults, sweeps: true });
  assert.equal(hits.length, 400);
  assert.ok(labels.length > 5 && labels.length < 100, String(labels.length));
  for (const a of labels) for (const b of labels) if (a !== b)
    assert.ok(a.x >= b.x + b.w || b.x >= a.x + a.w || Math.abs(a.y - b.y) >= LABEL_H, a.text + ' over ' + b.text);
  assert.ok(labels.some(l => l.text === String(Math.max(...events.map(e => e.size)))));
  const big = { size: 90, t: 1, places: [{ x: 0, y: 0, w: 20 }] }, small = { size: 5, t: 2, places: [{ x: 4, y: 0, w: 20 }] };
  assert.deepEqual([...placeLabels([small, big], []).keys()], [big]);
  assert.equal(placeLabels([big], [{ x: 0, y: 0, w: 20 }]).size, 0);
});
