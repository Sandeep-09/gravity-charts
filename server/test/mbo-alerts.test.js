import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Tape, T0 } from './mbo-tape.js';
import { alertsView } from '../src/mbo/alerts.js';
import { EstimateEngine } from '../src/mbo/estimate.js';
import { mboSettings } from '../src/mbo/settings.js';

test('one row per price: resting, then traded 1/5/30 s, then added and pulled per window', () => {
  const t = new Tape().start({ 400: { A: 50 }, 399: { B: 5 } }, { 401: { S: 5 } }); t.wait(100);
  alertsView(t.e);
  t.trade(400, 20, -1, 'A').set('bid', 400, { A: 30 }).wait(2000);
  t.trade(400, 10, -1, 'A').set('bid', 400, { A: 20, C: 30 }).set('bid', 399, {}).wait(300);
  const v = alertsView(t.e);
  assert.deepEqual(v.b, [[400, 50, 10, 30, 30, 30, 0, 30, 0, 30, 0], [399, 0, 0, 0, 0, 0, 5, 0, 5, 0, 5]]);
  assert.deepEqual([v.range, v.since, v.a], [[400, 400], T0 + 100, []]);
  t.wait(6000); assert.deepEqual(alertsView(t.e).b[0].slice(2, 5), [0, 0, 30]);
  t.gap(); assert.deepEqual([alertsView(t.e).ready, alertsView(t.e).b], [false, []]);
  t.snapshot(); assert.deepEqual([alertsView(t.e).range, alertsView(t.e).since], [null, t.ms]);
});

test('works from sizes per price, and stops counting when unused', () => {
  const e = new EstimateEngine({ settings: mboSettings('NIFTY') });
  e.book({ bids: [[100, 50]], asks: [[101, 30]], depthLevels: 5 }, 1000); alertsView(e);
  e.trade({ ts: 1100, pt: 101, size: 10, side: 1 }, 1100); e.book({ bids: [[100, 50]], asks: [[101, 25]], depthLevels: 5 }, 1200); e.clock(2300);
  assert.deepEqual(alertsView(e).a, [[101, 25, 0, 10, 10, 0, 0, 0, 0, 0, 0]]);
  e.tradeWin.expire(Date.now() + 400000); assert.equal(e.tradeWin.w, null);
});
