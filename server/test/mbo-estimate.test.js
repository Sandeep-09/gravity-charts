import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EstimateEngine } from '../src/mbo/estimate.js';
import { mboCapabilities, mboMode } from '../src/mbo/capabilities.js';
import { mboSettings, MBO_DEFAULTS } from '../src/mbo/settings.js';
import { META } from '../src/config.js';

const T = 1_000_000;
function make() {
  const events = [], e = new EstimateEngine({ settings: mboSettings('NIFTY'), onEvent: (x) => events.push(x) });
  const book = (ms, bids, asks, depthLevels = 20) => e.book({ bids, asks, depthLevels }, T + ms);
  const trade = (ms, pt, size, side) => e.trade({ ts: T + ms, pt, size, side }, T + ms);
  return { e, events, book, trade, at: (ms) => e.clock(T + ms), row: (k, pt) => e.flow.rows()[k].find((r) => r[0] === pt)?.slice(3, 5) || null };
}

test('size changes become added and pulled, with traded size taken out first', () => {
  const x = make();
  x.book(0, [[100, 50], [99, 40]], [[101, 60]]);
  assert.deepEqual(x.e.flow.rows(), { b: [], a: [] }, 'the first book is a starting point');
  x.trade(100, 101, 20, 1);
  x.book(200, [[100, 70], [99, 40]], [[101, 30]]);      // bid +20; ask -30 of which 20 traded
  assert.deepEqual(x.row('b', 100), [20, 0]);
  x.at(1250);
  assert.deepEqual(x.row('a', 101), [0, 10]);
});

test('a print after the book update still explains the drop', () => {
  const x = make();
  x.book(0, [[100, 50]], [[101, 60]]); x.book(200, [[100, 50]], [[101, 30]]); x.trade(700, 101, 30, 1); x.at(3000);
  assert.equal(x.row('a', 101), null);
});

test('prices scrolling out of the shown depth are not pulled; a full disappearance inside it is', () => {
  const x = make();
  x.book(0, [[100, 5], [99, 5], [98, 5]], [[101, 5], [102, 5], [103, 5]], 3);
  x.book(200, [[101, 9], [100, 5], [99, 5]], [[102, 5], [103, 5], [104, 5]], 3); // the market moved up one tick
  x.at(1400);
  assert.equal(x.row('b', 98), null); assert.equal(x.row('a', 104), null);
  assert.deepEqual(x.row('b', 101), [9, 0]); assert.deepEqual(x.row('a', 101), [0, 5]);
});

test('another depth, a crossed book or a long silence starts again instead of guessing', () => {
  const x = make();
  x.book(0, [[100, 5]], [[101, 5]], 200); x.book(100, [[100, 50]], [[101, 50]], 20);
  x.book(200, [[102, 5]], [[101, 5]], 20); x.book(300, [[100, 90]], [[101, 5]], 20);
  assert.deepEqual(x.e.flow.rows(), { b: [], a: [] });
  x.book(9000, [[100, 10]], [[101, 5]], 20);
  assert.deepEqual(x.events.map((e) => [e.k, e.reason, e.estimate]), [['reset', 'gap', true]]);
  x.book(9100, [], [], 20);
  assert.equal(x.e.known, true);
});

test('burst: fast prints one way across three prices, flagged as an estimate', () => {
  const x = make();
  x.trade(0, 101, 5, 1); x.trade(300, 102, 6, 1); x.trade(300, 102, 1, 1); x.trade(700, 103, 7, 1); x.at(2000);
  const [s] = x.events;
  assert.deepEqual([s.k, s.side, s.pt, s.pt2, s.prices, s.size, s.fills, s.agg, s.estimate], ['sweep', 1, 101, 103, 3, 19, 4, null, true]);
  const y = make();
  y.trade(0, 101, 5, 1); y.trade(300, 102, 6, 1); y.trade(600, 101, 7, 1); y.trade(1800, 102, 7, 1); y.trade(3000, 103, 7, 1); y.at(9000);
  assert.equal(y.events.length, 0);
});

test('possible reload: traded far more than shown while the size keeps coming back', () => {
  const x = make();
  x.book(0, [[100, 50]], [[101, 20]]);
  for (let i = 0; i < 4; i++) { const t = i * 500; x.trade(t + 100, 101, 15, 1); x.book(t + 200, [[100, 50]], [[101, 5]]); x.book(t + 400, [[100, 50]], [[101, 20]]); }
  const r = x.events.filter((e) => e.k === 'iceberg').at(-1);
  assert.deepEqual([r.status, r.side, r.shown, r.size, r.hidden, r.estimate], ['possible', -1, 20, 60, 40, true]);
  assert.ok(r.conf > 0 && r.conf <= 0.5);
  assert.equal(new Set(x.events.map((e) => e.id)).size, 1);
});

test('every tool says exact, estimate or unavailable with a reason', () => {
  const tools = ['icebergs', 'sweeps', 'flow', 'orders'], modes = (c) => tools.map((t) => c[t].mode);
  assert.deepEqual(modes(mboCapabilities(META.NQ)), ['exact', 'exact', 'exact', 'exact']);
  assert.deepEqual(modes(mboCapabilities(META.GC)), ['exact', 'exact', 'exact', 'exact']);
  assert.deepEqual(modes(mboCapabilities(META.NIFTY)), ['estimate', 'estimate', 'estimate', 'unavailable']);
  for (const c of [mboCapabilities(META.NIFTY_SPOT), mboCapabilities(META.NQ, false), mboCapabilities(null)]) assert.equal(mboMode(c), 'unavailable');
  for (const m of [META.NQ, META.NIFTY, META.NIFTY_SPOT]) for (const t of tools) {
    const { reason } = mboCapabilities(m)[t];
    assert.ok(reason.length > 10 && !reason.includes('\n'));
  }
});

test('threshold overrides: global, per root, and nonsense is ignored', () => {
  const o = { sweepMinPrices: 4, matchMs: 'x', nope: 1, flowWindowsMs: [5, 1, 2], GC: { sweepMinPrices: 2 } };
  assert.equal(mboSettings('NQ', o).sweepMinPrices, 4);
  assert.equal(mboSettings('GC', o).sweepMinPrices, 2);
  assert.equal(mboSettings('NQ', o).matchMs, MBO_DEFAULTS.matchMs);
  assert.deepEqual(mboSettings('NQ', o).flowWindowsMs, [1000, 5000, 30000]);
  assert.ok(!('nope' in mboSettings('NQ', o)));
});
