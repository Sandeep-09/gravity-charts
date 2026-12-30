import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.location ??= { protocol: 'http:', host: 'fixture' };
globalThis.WebSocket = class { close() {} send() {} };
globalThis.fetch = async () => Response.json([]);
for (const name of ['setTimeout', 'setInterval']) { const start = globalThis[name]; globalThis[name] = (...a) => start(...a).unref(); }
const { ladder, autoRows, FootprintPanel } = await import('../footprint-panel.js');

const bar = { t: 5, fp: [[100, 2, 1], [101, 1, 9], [102, 12, 3], [103, 0, 6]] }; // tick, sell, buy
test('totals, most traded price, value area and imbalances, worked by hand', () => {
  const f = ladder(bar); assert.deepEqual([f.buy, f.sell, f.total, f.delta, f.max], [19, 15, 34, 4, 12]);
  assert.deepEqual(f.rows.map(r => r.key), [103, 102, 101, 100]); assert.equal(f.rows.find(r => r.poc).key, 102);
  // 70% of 34 is 23.8: 15 at 102, then 10 at 101 gives 25
  assert.deepEqual(f.rows.filter(r => r.inValue).map(r => r.key), [102, 101]);
  // buy 9 at 101 against sell 2 at 100 and buy 3 at 102 against sell 1 at 101; buy 6 at 103 is under 3 x 12; sell 12 at 102 against buy 6 at 103 is only 2 x
  assert.deepEqual(f.rows.filter(r => r.buyImbalance).map(r => r.key), [102, 101]); assert.deepEqual(f.rows.filter(r => r.sellImbalance).map(r => r.key), []);
});
test('grouped rows add up and automatic rows fit', () => {
  const f = ladder(bar, 2); assert.deepEqual(f.rows.map(r => [r.key, r.sell, r.buy]), [[102, 12, 9], [100, 3, 10]]);
  assert.equal(autoRows(bar), 1); assert.equal(autoRows({ fp: [[0, 1, 1], [319, 1, 1]] }), 10); assert.equal(autoRows({ fp: [] }), 1);
});
test('the pointer wins over the selected bar, and a vanished bar falls back to the last', () => {
  const p = Object.create(FootprintPanel.prototype), bars = [1, 2, 3].map(t => ({ t })); Object.assign(p, { root: 'NQ', app: { active: { s: { root: 'NQ' }, bars } } });
  assert.equal(p.pick().bar.t, 3); p.kept = 1; assert.equal(p.pick().bar.t, 1); p.hover = 2; assert.equal(p.pick().bar.t, 2); p.hover = p.kept = 9; assert.equal(p.pick().why, 'Last bar'); p.root = 'GC'; assert.deepEqual(p.pick(), {});
});
