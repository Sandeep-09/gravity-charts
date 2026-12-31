import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Tape, T0 } from './mbo-tape.js';

const many = (id, n, size = 1) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${id}${i}`, size]));
// Seven bid prices: usual size 10, so 30 passes. `over` replaces queues.
const bids = (over = {}) => ({ 400: { a: 10 }, 399: { b: 10 }, 398: { c: 10 }, 397: { d: 10 }, 396: { e: 10 }, 395: { f: 10 }, 394: { g: 10 }, ...over });
const run = (t, seconds) => { for (let i = 0; i < seconds; i++) t.wait(1000); return t; };
const make = (over, s) => new Tape({ strongMinOrders: 20, ...s }).start(bids(over), { 401: { S: 5 } });

test('marked after the oldest order has rested 60 s and all tests held 30 s', () => {
  const t = run(make({ 398: many('q', 20, 1.5) }), 89);        // 20 orders, 30 lots = 3 x 10
  assert.equal(t.of('strong').length, 0);
  run(t, 1);
  const [e] = t.of('strong');
  assert.deepEqual([e.side, e.pt, e.size, e.orders, e.oldest, e.usual, e.active, e.t, e.t2], [1, 398, 30, 20, 90000, 10, true, T0 + 60000, T0 + 90000]);
  assert.deepEqual(t.e.strong.list(t.ms).map((x) => x.pt), [398]);
  t.set('bid', 398, many('q', 19, 1.6)); run(t, 1);
  assert.deepEqual(t.of('strong').map((x) => [x.active, x.end]), [[false, 'weaker']]);
});

test('19 orders, a size just below three times usual, or a break in between is not enough', () => {
  assert.equal(run(make({ 398: many('q', 19, 2) }), 120).of('strong').length, 0);
  assert.equal(run(make({ 398: many('q', 20, 1.45) }), 120).of('strong').length, 0);
  const t = run(make({ 398: many('q', 20, 1.5) }), 80);
  t.set('bid', 398, many('q', 19, 1.5)); run(t, 1); t.set('bid', 398, many('q', 20, 1.5)); run(t, 20);
  assert.equal(t.of('strong').length, 0);
});

test('three marks a side, the largest first; a free place goes to the next one', () => {
  const t = run(make({ 399: many('p', 20, 2), 398: many('q', 20, 3), 397: many('r', 20, 4), 396: many('s', 20, 5) , 393: { h: 10 }, 392: { i: 10 }, 391: { j: 10 } }), 91);
  assert.deepEqual(t.of('strong').map((e) => e.pt), [396, 397, 398]);
  t.set('bid', 397, {}); run(t, 1);
  assert.deepEqual(t.of('strong').map((e) => [e.pt, e.active, e.end]), [[396, true, null], [397, false, 'gone'], [398, true, null], [399, true, null]]);
});

test('a gap ends marks and starts the ages again', () => {
  const t = run(make({ 398: many('q', 20, 2) }), 95);
  t.gap(); t.snapshot(); run(t, 85);
  assert.deepEqual(t.of('strong').map((e) => [e.active, e.end]), [[false, 'unknown']]);
  run(t, 10); assert.equal(t.of('strong').length, 2);
  assert.equal(run(make({ 398: many('q', 20, 2) }, { strongOn: 0 }), 95).of('strong').length, 0);
});

test('without a setting, 8 orders are enough and 7 are not', () => {
  assert.equal(run(new Tape().start(bids({ 398: many('q', 8, 4) }), { 401: { S: 5 } }), 95).of('strong').length, 1);
  assert.equal(run(new Tape().start(bids({ 398: many('q', 7, 5) }), { 401: { S: 5 } }), 95).of('strong').length, 0);
});
