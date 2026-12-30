import test from 'node:test';
import assert from 'node:assert/strict';
import { TradeBarBuilder, joinOlder, unseen } from '../trade-bars.js';
import { fpRows } from '../bars.js';

const build = (kind, size, rows, tick = 1) => { const b = new TradeBarBuilder({ kind, size, tick, sessionOf: (t) => Math.floor(t / 1000) }); rows.forEach((r) => b.add(r)); return b.bars; };
const ohlc = (b) => [b.t, b.o, b.h, b.l, b.c, b.v, b.n];
const row = (t, price, size = 1, side = 1, id = null) => [t, price, size, side, null, id];

test('tick bars hold a fixed number of trades', () => {
  const bars = build('tick', 3, [row(1, 10, 2), row(2, 12, 1, -1), row(3, 9, 4), row(4, 11), row(5, 11, 3, -1)]);
  assert.deepEqual(bars.map(ohlc), [[1, 10, 12, 9, 9, 7, 3], [4, 11, 11, 11, 11, 4, 2]]);
  assert.deepEqual([bars[0].bv, bars[0].sv], [6, 1]);
  assert.deepEqual(fpRows(bars[0]), [[9, 0, 4], [10, 0, 2], [12, 1, 0]]);
  assert.equal(build('tick', 1, [row(1, 5), row(1, 5), row(1, 6)]).length, 3);
});

test('range bars close when a trade would exceed the range, and jumps are not filled', () => {
  // 4 ticks: 10..14 fits; 15 opens a bar; 15..11 fits; 30 jumps
  const bars = build('range', 4, [row(1, 10), row(2, 14), row(3, 12), row(4, 15), row(5, 11), row(6, 30)]);
  assert.deepEqual(bars.map(ohlc), [[1, 10, 14, 10, 12, 3, 3], [4, 15, 15, 11, 11, 2, 2], [6, 30, 30, 30, 30, 1, 1]]);
  // 2 ticks of 0.1: 1.0 to 1.2 is exactly the range, in spite of binary fractions
  assert.equal(build('range', 2, [row(1, 1.0), row(2, 1.2), row(3, 1.1)], 0.1).length, 1);
  assert.equal(build('range', 2, [row(1, 1.0), row(2, 1.3)], 0.1).length, 2);
});

test('a session starts a new bar, so bars do not depend on where history begins', () => {
  const day1 = [row(996, 5), row(997, 5), row(998, 5)], day2 = [row(1000, 5), row(1001, 5), row(1002, 5)];
  const last = (rows) => build('tick', 2, rows).filter((b) => b.t >= 1000).map(ohlc);
  assert.deepEqual(last([...day1, ...day2]), last([...day1.slice(1), ...day2]));
  assert.deepEqual(last([...day1, ...day2]).map((b) => b[0]), [1000, 1002]);
});

test('a late trade never moves the time axis back', () => {
  const bars = build('tick', 1, [row(500, 5), row(400, 6), row(501, 7)]);
  assert.deepEqual(bars.map((b) => b.t), [500, 500, 501]);
});

test('older pages join without losing or repeating trades of the shared instant', () => {
  const held = [row(5, 1, 1, 1, 'c'), row(5, 1, 1, 1, 'd'), row(6, 1, 1, 1, 'e')];
  const page = [row(4, 1, 1, 1, 'a'), row(5, 1, 1, 1, 'b'), row(5, 1, 1, 1, 'c'), row(5, 1, 1, 1, 'd')];
  assert.deepEqual(joinOlder(page, held).map((r) => r[5]), ['a', 'b', 'c', 'd', 'e']);
  assert.equal(joinOlder([], held), held);
  assert.deepEqual(joinOlder([row(3, 1, 1, 1, 'z')], held).map((r) => r[5]), ['z', 'c', 'd', 'e']);
});

test('live trades already in the history answer are dropped once each', () => {
  const rows = [row(4, 1), row(5, 1), row(5, 1)];
  assert.deepEqual(unseen([row(5, 1), row(5, 1), row(5, 1), row(6, 1)], rows), [row(5, 1), row(6, 1)]);
});
