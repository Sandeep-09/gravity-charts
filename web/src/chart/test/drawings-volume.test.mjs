// Anchored VWAP maths and fixed-range profile rows (pure, no chart).
import test from 'node:test';
import assert from 'node:assert/strict';
import { vwapModel, vwapPoints, profileRows, profileMax } from '../drawings/volume.js';

const close = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);

const bars = [
  { t: 1000, o: 10, h: 12, l: 8, c: 10, v: 2 },     // typical 10
  { t: 2000, o: 10, h: 14, l: 10, c: 14, v: 2 },    // typical 12.67
  { t: 3000, o: 14, h: 14, l: 12, c: 12, v: 0 },    // no volume: keeps the running value
];

test('VWAP is volume weighted and ignores zero-volume bars', () => {
  const m = vwapModel(bars);
  assert.equal(m.value.length, 3);
  close(m.value[0], 10);
  const typ1 = (14 + 10 + 14) / 3;
  close(m.value[1], (10 * 2 + typ1 * 2) / 4);
  close(m.value[2], m.value[1]);
  assert.equal(m.volume, 4);
  assert.equal(m.sd.length, 3);
  assert.ok(m.sd[1] > 0);
});

test('VWAP is flat for a single price', () => {
  const flat = vwapModel([{ h: 5, l: 5, c: 5, v: 10 }, { h: 5, l: 5, c: 5, v: 30 }]);
  close(flat.value[1], 5);
  close(flat.sd[1], 0);
});

test('empty input is safe', () => {
  const m = vwapModel([]);
  assert.deepEqual(m.value, []);
  assert.deepEqual(m.sd, []);
  assert.equal(m.volume, 0);
  assert.deepEqual(vwapModel(null).value, []);
});

test('vwapPoints projects through the chart helpers', () => {
  const xAtTime = t => t / 1000;
  const yAtPrice = p => 1000 - p * 10;
  const v = vwapPoints(bars, xAtTime, yAtPrice);
  assert.equal(v.points.length, 3);
  close(v.points[0][0], 1.001);      // t + 1, projected
  close(v.points[0][1], yAtPrice(v.model.value[0]));
  assert.equal(v.sd.length, 3);
  assert.ok(v.sd[1] > 0);
  assert.ok(v.model);
});

test('profile rows are passed through when small enough', () => {
  const rows = [[100, 5, 9], [101, 3, 2]];
  assert.deepEqual(profileRows(rows), rows);
  assert.deepEqual(profileRows(null), []);
  assert.deepEqual(profileRows([[1, 2]]), []);       // rows need a price and two sides
});

test('large profile rows are bucketed without losing volume', () => {
  const many = Array.from({ length: 100 }, (_, i) => [1000 + i, 1, 2]);
  const out = profileRows(many, 10);
  assert.equal(out.length, 10);
  const total = out.reduce((n, r) => n + r[1] + r[2], 0);
  assert.equal(total, 300);
  assert.equal(out[0][0], 1000);
  // a bucket keeps the first price of its group
  assert.equal(out[1][0], 1010);
});

test('profileMax is never zero, so bar widths stay finite', () => {
  assert.equal(profileMax([]), 1);
  assert.equal(profileMax([[1, 0, 0]]), 1);
  assert.equal(profileMax([[1, 5, 9], [2, 1, 1]]), 14);
});
