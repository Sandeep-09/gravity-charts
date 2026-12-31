import test from 'node:test';
import assert from 'node:assert/strict';
import { capabilities, clock, combine, Prints, summary, visible } from '../model.js';

test('empty tape, invalid inputs and a single raw print', () => {
  const s = new Prints('GC', 'raw');
  s.push([1, NaN, 2, 1]);
  s.push([1, 10, 0, -1]);
  s.push([2, 10, 4, 0]);
  assert.deepEqual(combine([s], 1), []);
  assert.deepEqual(summary([], 42), { buys: 0, sells: 0, rate: 0 });
  s.push([2, 10, 6.5, 1]);
  assert.equal(combine([s], 6.5)[0].size, 6.5);
});

test('time groups anchor the inclusive window at the first fill and filter afterwards', () => {
  const s = new Prints('NQ', 'time', 100);
  for (const t of [10, 80, 110, 111, 5000]) s.push([t, 100, 2, 1]);
  assert.deepEqual(s.rows.map(r => [r.t, r.size]), [[110, 6], [111, 2], [5000, 2]]);
  assert.deepEqual(combine([s], 6).map(r => r.fills), [3]);
});

test('time grouping splits on price and side even at the same timestamp', () => {
  const s = new Prints('NQ', 'time', 100);
  s.push([10, 101, 1, 1]);
  s.push([10, 102, 1, 1]);
  s.push([10, 102, 1, -1]);
  assert.deepEqual(combine([s], 1).map(r => r.side), [-1, 1, 1]);
});

test('same ID across batches uses VWAP and preserves the prior snapshot', () => {
  const s = new Prints('NQ', 'id');
  const old = s.push([10, 100, 3, -1, 7]).row;
  const { row, previousSize } = s.push([20, 104, 1, -1, '7']);
  assert.equal(old.size, 3);
  assert.equal(previousSize, 3);
  assert.deepEqual([row.t, row.price, row.size, row.fills], [20, 101, 4, 2]);
});

test('missing IDs, interruptions and side changes keep fills separate', () => {
  const s = new Prints('NQ', 'id');
  for (const id of [null, undefined, 0, '0', '', 3, 4, 3]) s.push([10, 100, 2, 1, id]);
  s.push([11, 100, 2, -1, 3]);
  assert.equal(s.rows.length, 9);
});

test('different symbols stay independent and interleave newest first', () => {
  const a = new Prints('NQ', 'id'), b = new Prints('GC', 'id');
  a.push([10, 100, 3, 1, 7]);
  a.push([30, 101, 1, 1, 8]);
  b.push([20, 100, 4, 1, 7]);
  assert.deepEqual(combine([a, b], 1).map(r => [r.root, r.size]), [['NQ', 1], ['GC', 4], ['NQ', 3]]);
});

test('five second pace excludes future and expired prints', () => {
  const rows = [6001, 6000, 5800, 1001, 1000].map(t => ({ t, side: t === 5800 ? -1 : 1 }));
  assert.deepEqual(summary(rows, 6000), { buys: 2, sells: 1, rate: 0.6 });
  assert.deepEqual(summary(rows, 12000), { buys: 0, sells: 0, rate: 0 });
});

test('clock uses chart zone and pads milliseconds', () => {
  assert.equal(clock(7, 'Asia/Kolkata', true), '05:30:00.007');
  assert.equal(clock(1234, 'UTC', false), '00:00:01');
});

test('virtual range includes overscan and stops at the last row', () => {
  assert.deepEqual(visible(4000, 2200, 220), [97, 113]);
  assert.deepEqual(visible(10, 0, 221), [0, 10]);
  assert.deepEqual(visible(0, 0, 220), [0, 0]);
});

test('price-only and estimated symbols restrict grouping', () => {
  assert.deepEqual(capabilities({ kind: 'INDEX' }), { trades: false, estimate: false, ids: false });
  assert.deepEqual(capabilities({ exchange: 'NSE' }), { trades: true, estimate: true, ids: false });
  assert.equal(capabilities({ exchange: 'CME' }).ids, true);
});
