import test from "node:test";
import assert from "node:assert/strict";
import { INDICATORS } from "../index.js";
import { sizeBucket, sizeEdges, barIndexAt, cvdBuckets } from "../parity-flow.js";

const M = 60000;
const run = (id, ctx) => INDICATORS[id].compute({ tick: 0.25, symbol: "NQZ6", inputs: {}, ...ctx });
const bar = (t, c, v = 10, bv = 5, sv = 5, extra = {}) => ({ t, o: c, h: c, l: c, c, v, bv, sv, n: 1, ...extra });

test("size buckets: edges are unique and the last bucket is open-ended", () => {
  assert.deepEqual(sizeEdges(5, 1, 5), [1, 5]);
  assert.equal(sizeBucket(1, [1, 5, 25]), 0);
  assert.equal(sizeBucket(5, [1, 5, 25]), 1);
  assert.equal(sizeBucket(6, [1, 5, 25]), 2);
  assert.equal(sizeBucket(26, [1, 5, 25]), 3);
});

test("barIndexAt finds the bar and rejects times beyond the last interval", () => {
  const bars = [{ t: 0 }, { t: 60000 }, { t: 120000 }];
  assert.equal(barIndexAt(bars, 0), 0);
  assert.equal(barIndexAt(bars, 59999), 0);
  assert.equal(barIndexAt(bars, 60000), 1);
  assert.equal(barIndexAt(bars, -1), -1);
  assert.equal(barIndexAt(bars, 180000), -1);
});

test('CVD does not classify unobserved tape, out-of-range prints, or overnight gaps as zero flow', () => {
  const bars = [bar(0, 100), bar(M, 100), bar(10 * M, 100)];
  const outside = cvdBuckets(bars, [[-10, 100, 2, 1], [11 * M, 100, 3, -1]], [1, 5, 25], 'none', 'NQ', 60);
  assert.equal(outside.hasTrades, false);
  assert.ok(outside.values.every(v => v.every(Number.isNaN)));
  const partial = cvdBuckets(bars, [[M + 1, 100, 3, 1], [4 * M, 100, 100, -1], [10 * M + 1, 100, 50, 0]], [1, 5, 25], 'none', 'NQ', 60);
  assert.deepEqual(Array.from(partial.values[1]), [NaN, 3, 3]);
  assert.equal(partial.values[3][2], 0);
});

test("CVD by Size accumulates each bucket and resets at the session open", () => {
  const open = Date.UTC(2026, 9, 20, 22, 0);
  const bars = [bar(open - M, 100), bar(open, 100), bar(open + M, 100)];
  const trades = [
    [open - M + 10, 100, 1, 1],
    [open - M + 20, 100, 5, -1],
    [open - M + 30, 100, 30, 1],
    [open + 10, 100, 2, 1],
    [open + 20, 100, 10, -1],
  ];
  const { values, breaks } = cvdBuckets(bars, trades, [1, 5, 25], "session", "NQZ6");
  // The first bar belongs to a session whose open is not loaded.
  assert.deepEqual([...values[0]], [NaN, 0, 0]);
  assert.deepEqual([...values[1]], [NaN, 2, 2]);
  assert.deepEqual([...values[2]], [NaN, -10, -10]);
  assert.deepEqual([...values[3]], [NaN, 0, 0]);
  assert.deepEqual(breaks, [1]);
  const r = run("cvdsize", { bars, trades, inputs: { b1: 1, b2: 5, b3: 25 } });
  assert.deepEqual(r.plots.map(p => p.id), ["cvd0", "cvd1", "cvd2", "cvd3"]);
  assert.match(r.status, /Trade-size buckets/);
});

test("CVD by Size without a tape says so instead of drawing flat lines", () => {
  const bars = [bar(0, 100), bar(M, 100)];
  const r = run("cvdsize", { bars, trades: [] });
  assert.match(r.status, /No tape/);
  assert.ok(r.plots.every(p => [...p.values].every(Number.isNaN)));
});

test("CVD Flow Dominance is the rolling buy share and crosses zero with the flow", () => {
  const bars = [bar(0, 100, 10, 9, 1), bar(M, 100, 10, 8, 2), bar(2 * M, 100, 10, 2, 8)];
  const r = run("cvddominance", { bars, inputs: { length: 1, smooth: 1 } });
  assert.equal(r.plots[0].values[0], 80);
  assert.equal(r.plots[1].values[2], -60);
  assert.deepEqual(r.levels.map(l => l.value), [0, 25, -25]);
  const two = run("cvddominance", { bars, inputs: { length: 2 } });
  assert.equal(two.plots[0].values[1], 70); // (17 - 3) / 20
});

test("Volume Ratio compares to a rolling average and flags the spike", () => {
  const bars = [bar(0, 100, 10), bar(M, 100, 10), bar(2 * M, 100, 30)];
  const r = run("volratio", { bars, inputs: { length: 2, smooth: 1 } });
  assert.ok(Number.isNaN(r.plots[0].values[0]));
  assert.equal(r.plots[0].values[1], 1);
  assert.equal(r.plots[0].values[2], 1.5);
  assert.equal(r.levels[0].value, 1);
  const pct = run("volratio", { bars, inputs: { length: 2, mode: "Percent" } });
  assert.equal(pct.plots[0].values[2], 150);
  assert.equal(pct.levels[0].value, 100);
});
