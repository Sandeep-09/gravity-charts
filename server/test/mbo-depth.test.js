import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Tape, T0 } from './mbo-tape.js';
import { depthView, liquidityView, filteredDepth } from '../src/mbo/depth.js';
import { parseMboOptions } from '../src/mbo/views.js';
import { EstimateEngine } from '../src/mbo/estimate.js';
import { mboSettings } from '../src/mbo/settings.js';

const tape = (s) => new Tape(s).start({ 400: { A: 5, B: 20 }, 398: { C: 10 } }, { 401: { S: 30 }, 411: { U: 4 } });
const ALL = { min: 0, max: null };

test('only orders between the two sizes count, by what they show now', () => {
  const t = tape(); t.wait(100);
  assert.deepEqual(filteredDepth(t.e, { min: 5, max: 20 }, 40), { b: [[400, 25, 2], [398, 10, 1]], a: [] });
  assert.deepEqual(depthView(t.e, { min: 10, max: null, ticks: 1 }).b, [[400, 20, 1]]);
  t.trade(400, 11, -1, 'B');                            // 9 left before the book says so
  assert.deepEqual(filteredDepth(t.e, { min: 10, max: null }, 40).b, [[398, 10, 1]]);
});

test('liquidity: weights by distance and imbalance, with and without a filter', () => {
  const t = tape({ liqTicks: 10 }); t.wait(100);
  // mid 400.5: 25 x 0.95 + 10 x 0.75 = 31.25; 30 x 0.95 = 28.5 (411 is out of reach)
  assert.deepEqual([liquidityView(t.e, ALL).bid, liquidityView(t.e, ALL).ask, liquidityView(t.e, ALL).imb], [31.25, 28.5, 0.046]);
  const x = liquidityView(t.e, { min: 20, max: null });  // 20 x 0.95 = 19
  assert.deepEqual([x.bid, x.ask, x.imb], [19, 28.5, -0.2]);
});

test('history: a column holds the book at its end; gaps are marked; wider columns take the largest', () => {
  const t = tape({ liqTicks: 10 }), f = t.e.depth.use('depth', { min: 10, max: null }, 0), l = t.e.depth.use('liquidity', ALL, 0);
  t.wait(500).set('bid', 398, { C: 12 }); t.wait(600).set('bid', 398, { C: 15 }); t.wait(1000);
  const get = (o) => t.e.depth.depth(f, { from: 0, to: 9e9, resMs: 1000, ...o });
  assert.deepEqual(get(), [{ t: T0, b: [[400, 20], [398, 12]], a: [[401, 30]] }, { t: T0 + 1000, b: [[400, 20], [398, 15]], a: [[401, 30]] }]);
  assert.deepEqual(get({ resMs: 5000, hi: 399 }), [{ t: T0, b: [[398, 15]], a: [] }]);
  t.gap();
  assert.deepEqual(get().at(-1), { t: T0 + 2000, gap: true });
  assert.deepEqual(t.e.depth.points(l, { from: T0, to: T0 }), [[T0, 32.75, 28.5, 0.0694]]); // 23.75 + 12 x 0.75
  assert.deepEqual(t.e.depth.points(l, { from: T0 + 2000, to: 9e9 }), [[T0 + 2000, null, null, null]]);
});

test('nothing is kept for filters nobody uses; places and columns are limited', () => {
  const t = tape({ depthMaxFilters: 2, depthHistoryCols: 3, depthKeepMs: 5000 }), d = t.e.depth;
  t.wait(5000); assert.equal(d.map.size, 0);
  const f = d.use('depth', { min: 1, max: null }, 10000); d.use('depth', { min: 2, max: null }, 10000);
  assert.equal(d.use('depth', { min: 3, max: null }, 11000), null, 'both are being watched');
  for (let i = 0; i < 2000; i++) t.wait(1000);
  assert.equal(d.depth(f, { from: 0, to: 9e9, resMs: 1000 }).length, 3); assert.ok(f.cols.length < 1100);
  assert.equal(d.use('depth', { min: 2, max: null }, 13500).cols.length > 0, true);
  assert.ok(d.use('depth', { min: 3, max: null }, 14000)); assert.ok(!d.map.has('depth:1:null'), 'the one unused longest makes room');
  d.expire(18600); assert.deepEqual([...d.map.keys()], ['depth:3:null']);
});

test('sizes per price only: liquidity without a filter, no filtered depth, no points from an old book', () => {
  const e = new EstimateEngine({ settings: mboSettings('NIFTY', { estLiqTicks: 10 }) }), f = e.depth.use('liquidity', ALL, 0);
  e.book({ bids: [[100, 50]], asks: [[102, 30]], depthLevels: 5 }, 1000); e.clock(2100);
  assert.deepEqual(e.depth.points(f, { from: 0, to: 9e9 }), [[1000, 45, 27, 0.25]]);
  e.clock(9000); e.clock(12000);
  assert.equal(e.depth.points(f, { from: 0, to: 9e9 }).length, 1);
  assert.throws(() => parseMboOptions({ liquidity: { min: 5 } }, true), /order IDs/);
  assert.throws(() => parseMboOptions({ depth: { min: 5 } }, true), /order IDs/);
  assert.deepEqual(parseMboOptions({ liquidity: true }, true).views[0].args, ALL);
});
