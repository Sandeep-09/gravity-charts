import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Tape, T0 } from './mbo-tape.js';
import { queueView, placed } from '../src/mbo/queue.js';
import { parseMboOptions } from '../src/mbo/views.js';

const tape = (s) => new Tape(s).start({ 400: { A: 5, B: 7 } }, { 401: { S: 5 } });
const at = (t, T, pt = 400) => { const { ok, ahead, ordersAhead, aheadAtStart, traded, pulled, movedBack, waiting, tradedBehind, reached } = placed(t.e, { side: 1, pt, t: T }); return ok ? [ahead, ordersAhead, aheadAtStart, traded, pulled, movedBack, waiting, tradedBehind, reached] : null; };

test('queue order, sizes, ages and the cap on orders shown', () => {
  const t = tape(); t.wait(1000).set('bid', 400, { A: 5, B: 7, C: 3 }).set('bid', 398, { D: 1 }).wait(500);
  const v = queueView(t.e, { levels: 1, orders: 2, pt: null, place: null });
  assert.deepEqual(v.b, [{ pt: 400, size: 15, orders: 3, complete: true, rows: [['A', 5, null, 1500], ['B', 7, null, 1500]] }]);
  assert.deepEqual(queueView(t.e, { levels: 1, orders: 5, pt: 400, place: null }).b[0].rows[2], ['C', 3, 500, 500]);
});

test('volume ahead: trades and cancels ahead count, later orders do not', () => {
  const t = tape(); t.wait(1000);
  const T = t.ms;                                       // 12 ahead
  t.wait(10).set('bid', 400, { A: 5, B: 7, C: 3 });
  assert.deepEqual(at(t, T), [12, 2, 12, 0, 0, 0, 0, 0, false]);
  t.trade(400, 2, -1, 'A').set('bid', 400, { A: 3, B: 7, C: 3 }).wait(10);
  assert.deepEqual(at(t, T), [10, 2, 12, 2, 0, 0, 0, 0, false]);
  t.set('bid', 400, { A: 3, C: 3 }).wait(10);           // B leaves; a print could still explain it
  assert.deepEqual(at(t, T), [3, 1, 12, 2, 0, 0, 7, 0, false]);
  t.wait(300);
  assert.deepEqual(at(t, T), [3, 1, 12, 2, 7, 0, 0, 0, false]);
  t.trade(400, 3, -1, 'A').trade(400, 1, -1, 'C').set('bid', 400, { C: 2 }).wait(10);
  assert.deepEqual(at(t, T), [0, 0, 12, 5, 7, 0, 0, 1, true], 'an order behind ours traded: ours would have been reached');
});

test('an order made larger, and an iceberg refill, go behind ours', () => {
  const t = tape(); t.wait(1000);
  const T = t.ms;
  t.wait(10).set('bid', 400, { B: 7, A: 9 }).wait(10);
  assert.deepEqual(at(t, T), [7, 1, 12, 0, 0, 5, 0, 0, false]);
  t.trade(400, 7, -1, 'B').set('bid', 400, { A: 9, B: 7 }).wait(10);
  assert.deepEqual(at(t, T), [0, 0, 12, 7, 0, 5, 0, 0, false]);
});

test('a time before the book was known, or beyond what is held, is refused', () => {
  const t = tape({ queueLogMax: 16 }); t.wait(1000);
  assert.match(placed(t.e, { side: 1, pt: 400, t: T0 - 1 }).reason, /not known/);
  const T = t.ms;
  for (let i = 0; i < 20; i++) t.wait(10).trade(401, 1, 1, 'S').set('ask', 401, { S: 5 + i % 2 });
  assert.match(placed(t.e, { side: 1, pt: 400, t: T }).reason, /Too long ago/);
  t.gap(); assert.equal(placed(t.e, { side: 1, pt: 400, t: t.ms }).ok, false);
  t.wait(100).snapshot();
  assert.equal(placed(t.e, { side: 1, pt: 400, t: T }).ok, false);
  assert.deepEqual(at(t, t.ms), [12, 2, 12, 0, 0, 0, 0, 0, false]);
});

test('options are checked and capped', () => {
  assert.deepEqual(parseMboOptions(null), { kinds: [], views: [] });
  assert.deepEqual(parseMboOptions({ queue: { levels: 999, orders: 999 } }).views[0].args, { levels: 50, orders: 200, pt: null, place: null });
  for (const x of [[], { kinds: ['life'] }, { queue: { place: { side: 0, pt: 1 } } }, { queue: { pt: 'x' } }]) assert.throws(() => parseMboOptions(x));
  assert.throws(() => parseMboOptions({ queue: true }, true), /order IDs/);
});
