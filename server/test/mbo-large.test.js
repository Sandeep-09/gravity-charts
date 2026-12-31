import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Tape, T0 } from './mbo-tape.js';
import { EstimateEngine } from '../src/mbo/estimate.js';
import { MboStore } from '../src/mbo/store.js';
import { mboSettings } from '../src/mbo/settings.js';

const pick = (e, ...f) => f.map((k) => e[k]);
const tape = (s) => new Tape(s).start({ 400: { B: 5 }, 399: { C: 5 } }, { 401: { A: 5 } });

test('a large order appears, moves, is hit in part and then pulled', () => {
  const t = tape();
  t.wait(100).set('bid', 400, { B: 5, L: 60 });
  t.wait(1000).set('bid', 400, { B: 5 }).set('bid', 399, { C: 5, L: 60 });   // same ID at another price
  t.wait(1000);
  let [e] = t.of('large');
  assert.deepEqual(pick(e, 'side', 'pt', 'from', 'moves', 'size', 'left', 'pulled', 'state', 'since', 'oid'), [1, 399, 400, 1, 60, 60, 0, 'resting', T0 + 100, 'L']);
  assert.deepEqual(e.path, [[T0 + 100, 400], [T0 + 1100, 399]]);
  t.trade(399, 20, -1, 'L').set('bid', 399, { C: 5, L: 40 }).wait(300);
  t.set('bid', 399, { C: 5 }).wait(600);
  assert.equal(t.of('large').length, 1);
  [e] = t.of('large');
  assert.deepEqual(pick(e, 'traded', 'pulled', 'left', 'state', 'active'), [20, 40, 0, 'pulled', false]);
  assert.ok(!('estimate' in e));
  assert.deepEqual(t.e.large.list(), []);
});

test('fully traded, with the print before or after the book update', () => {
  for (const first of [true, false]) {
    const t = tape(); t.wait(100).set('ask', 401, { A: 5, L: 50 }).wait(300);
    if (first) t.trade(401, 50, 1, 'L').set('ask', 401, { A: 5 }); else t.set('ask', 401, { A: 5 }).trade(401, 50, 1, 'L');
    t.wait(600);
    assert.deepEqual(pick(t.of('large')[0], 'traded', 'pulled', 'state'), [50, 0, 'traded']);
  }
});

test('an order below the limit counts from the moment it is made large enough', () => {
  const t = tape(); t.wait(100).set('bid', 400, { B: 5, L: 49 }).wait(400);
  assert.equal(t.of('large').length, 0);
  t.set('bid', 400, { B: 5, L: 50 }).wait(300);
  assert.deepEqual(pick(t.of('large')[0], 't', 'since', 'size'), [T0 + 500, T0 + 100, 50]);
});

test('a gap ends what was followed as unknown; the snapshot starts a new record without an age', () => {
  const t = new Tape().start({ 400: { L: 70 } }, { 401: { A: 5 } }); t.wait(500);
  assert.equal(t.of('large')[0].since, null, 'it was there before we were');
  t.gap(); t.wait(100).snapshot().wait(300);
  assert.deepEqual(t.of('large').map((e) => [e.t, e.state, e.since]), [[T0, 'unknown', null], [T0 + 600, 'resting', null]]);
});

test('the number followed is limited, and largeOn 0 follows none', () => {
  const t = tape({ largeMaxActive: 1 }); t.wait(1).set('bid', 400, { B: 5, L: 60, M: 60 }).wait(300);
  assert.equal(t.of('large').length, 1); assert.equal(t.e.large.dropped, 1);
  const off = tape({ largeOn: 0 }); off.wait(1).set('bid', 400, { L: 60 }).wait(300);
  assert.equal(off.of('large').length, 0);
});

test('sizes per price only: a large level, always an estimate; traded, pulled or out of sight', () => {
  const run = (after) => {
    const ev = [], e = new EstimateEngine({ settings: mboSettings('NIFTY'), onEvent: (x) => x.k === 'large' && ev.push(x) });
    const asks = [[106, 10]], book = (ms, big, base = 100) => e.book({ bids: [[base, 10], [base - 1, 12], [base - 2, big], [base - 3, 8], [base - 4, 10]].filter((r) => r[1]), asks, depthLevels: 5 }, 1000 + ms);
    book(0, 49); book(200, 50); e.clock(1500);                      // middle size 10, five times is 50
    assert.deepEqual(ev.map((x) => pick(x, 'pt', 'size', 'state', 'estimate', 'oid')), [[98, 50, 'resting', true, null]]);
    after(e, book); e.clock(4000); return ev.at(-1);
  };
  assert.deepEqual(pick(run((e, book) => { e.trade({ ts: 1600, pt: 98, size: 40, side: -1 }, 1600); book(700, 10); }), 'state', 'traded', 'pulled'), ['traded', 40, 0]);
  assert.deepEqual(pick(run((e, book) => book(700, 10)), 'state', 'traded', 'pulled'), ['pulled', 0, 40]);
  assert.equal(run((e, book) => book(700, 9, 105)).state, 'unknown');
});

test('store keeps the newest price of a moved order', () => {
  const s = new MboStore(':memory:', { retentionMs: 1e9 }), t = tape();
  t.wait(100).set('bid', 400, { B: 5, L: 60 }).wait(300).set('bid', 400, { B: 5 }).set('bid', 399, { C: 5, L: 60 }).wait(300);
  for (const e of t.events) s.event('NQZ6', e);
  s.flush();
  assert.deepEqual(s.events({ sym: 'NQZ6', from: 0, to: 9e9, kinds: ['large'] }).events, t.of('large'));
  s.close();
});

test('a display after an overfill can cross the large threshold and correct the remaining size', () => {
  const t = tape().trade(401, 6, 1, 'A').set('ask', 401, { A: 55 });
  assert.deepEqual(t.e.large.list().map(e => [e.size, e.left, e.traded]), [[55, 55, 6]]);
  t.trade(401, 56, 1, 'A').set('ask', 401, { A: 30 });
  assert.equal(t.e.large.list()[0].left, 30);
});
