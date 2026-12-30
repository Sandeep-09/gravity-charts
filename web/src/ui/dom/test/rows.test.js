import test from 'node:test';
import assert from 'node:assert/strict';
import { depthRows, profileRows, flowRows, updateReloads } from '../rows.js';

test('empty profile and one price', () => {
  assert.equal(profileRows([], 1).poc, undefined);
  const p = profileRows([[47, 0, 1]], 1);
  assert.deepEqual([p.poc, p.val, p.vah], [47, 47, 47]);
  assert.equal(p.levels.get(47).single, true);
});

test('grouped profile keeps sell/buy order and accumulates from low to high across gaps', () => {
  const p = profileRows([[12, 1, 8], [9, 3, 1], [8, 2, 0], [16, 1, 0]], 2);
  assert.deepEqual([...p.levels.keys()], [8, 12, 16]);
  assert.deepEqual([...p.levels.values()].map(r => [r.volume, r.delta, r.running]), [[6, -4, -4], [9, 7, 3], [1, -1, 2]]);
  assert.deepEqual([p.poc, p.val, p.vah], [12, 8, 12]);
  assert.equal(p.levels.get(16).single, true);
  assert.equal(p.levels.get(12).imbalance.buy, true);
});

test('value area expands down on a tie and stops after 70%', () => {
  const p = profileRows([[1, 1, 1], [2, 2, 4], [3, 1, 1]], 1);
  assert.deepEqual([p.val, p.vah], [1, 2]);
  assert.equal(p.levels.get(3).valueArea, false);
  assert.equal(p.levels.get(2).imbalance.buy, true);
});

test('grouped depth retains both sides, sums order counts and leaves missing counts blank', () => {
  const d = depthRows({ bids: [[11, 4, 1], [10, 3, 2], [9, 5]], asks: [[12, 6, 3]] }, 5);
  assert.deepEqual(d.levels.get(10), { bids: 7, asks: 6, count: 6, bidsMax: 4, asksMax: 6 });
  assert.equal(d.levels.get(5).count, null);
  assert.equal(d.peak, 7);
});

test('live flow selects declared pairs and sums added minus pulled per group', () => {
  const f = { windows: [1000, 5000, 30000], b: [[10, 3, 4, 7, 8, 20, 12]], a: [[11, 2, 0, 6, 2, 8, 22]] };
  assert.deepEqual(flowRows(f, 2, 5000).get(10), { added: 13, pulled: 10, net: 3 });
  assert.equal(flowRows(f, 1, 1000).get(10).net, -1);
  assert.equal(flowRows(f, 2, 30000).get(10).net, -6);
  assert.equal(flowRows(f, 2, 10000).size, 0);
});

test('history uses one pair, separates ticks and scales quantities once', () => {
  const rows = flowRows({ b: [[4, 2, 6]], a: [[4, 1, 0], [5, 100, 0]] }, 1, null, 6.5);
  assert.deepEqual(rows.get(4), { added: 19.5, pulled: 39, net: -19.5 });
});

test('iceberg corrections replace by id and inactive or reset events clear marks', () => {
  const events = new Map();
  const e = { k: 'iceberg', id: 'A', pt: 7, refills: 1 };
  updateReloads(events, [e, { ...e, refills: 3 }]);
  assert.equal(events.size, 1);
  assert.equal(events.get('A').refills, 3);
  updateReloads(events, [{ ...e, active: false }]);
  assert.equal(events.size, 0);
  updateReloads(events, [e, { k: 'reset' }]);
  assert.equal(events.size, 0);
});

test('one lot at a raw extreme is still marked after grouping and display scaling', () => {
  const p = profileRows([[10, 6.5, 0], [11, 13, 0], [12, 0, 26]], 2, 6.5);
  assert.equal(p.levels.get(10).single, true);
  assert.equal(p.levels.get(12).single, undefined);
});

test('a missing live pair is blank, while balanced flow has an explicit zero', () => {
  const rows = flowRows({ windows: [5000], b: [[1, 3], [2, 6, 6]] }, 1, 5000);
  assert.equal(rows.has(1), false);
  assert.equal(rows.get(2).net, 0);
});
