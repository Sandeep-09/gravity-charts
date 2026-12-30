// RSI divergence on hand-made turning points, and the Keltner and Donchian alert conditions.
import test from "node:test";
import assert from "node:assert/strict";
import { INDICATORS } from "../index.js";
import { rsiDivergences } from "../oscillators.js";
import { assertShape } from "./shape-contract.mjs";
import { charts } from "./output-digest.mjs";

const M = 60000;
const bar = (i, l, h, c = (l + h) / 2) => ({ t: Date.UTC(2026, 9, 20) + i * M, o: c, h, l, c, v: 1 });

test("RSI divergence: a lower price low with a higher RSI low, reported when the second turn is confirmed", () => {
  //            0   1   2   3   4   5   6   7
  const rsi = [50, 40, 30, 45, 50, 35, 44, 48]; // lows at 2 (30) and 5 (35)
  const low = [100, 98, 95, 97, 99, 93, 96, 98]; // price 95, then 93
  const bars = low.map((l, i) => bar(i, l, 200));
  assert.deepEqual(rsiDivergences(bars, rsi, 1, 60), [{ dir: 1, from: 2, to: 5, at: 6 }]);
  assert.deepEqual(rsiDivergences(bars, rsi, 1, 2), [], "the turns are 3 candles apart");
  assert.deepEqual(rsiDivergences(bars.slice(0, 7), rsi.slice(0, 7), 1, 60), [], "bar 6 is the newest and may still be forming");
  const higher = low.map((l, i) => bar(i, i === 5 ? 96 : l, 200));
  assert.deepEqual(rsiDivergences(higher, rsi, 1, 60), [], "both lows rise");
});

test("RSI divergence: a higher price high with a lower RSI high is bearish; warm-up blanks are skipped", () => {
  const rsi = [NaN, 50, 70, 55, 50, 65, 60, 52];
  const high = [100, 101, 105, 102, 101, 108, 104, 103];
  assert.deepEqual(rsiDivergences(high.map((h, i) => bar(i, 1, h)), rsi, 1, 60), [{ dir: -1, from: 2, to: 5, at: 6 }]);
});

test("RSI: divergences are off by default, sit on the confirming candle and never move", () => {
  const { bars } = charts().cme, run = (b, inputs) => INDICATORS.rsi.compute({ bars: b, inputs, tick: 0.25, symbol: "NQZ6", chartTf: 60 });
  assert.equal(run(bars, {}).shapes.length, 0);
  const all = run(bars, { showDivergence: true }), marks = all.shapes.map((s) => [s.i, s.kind]);
  assert.ok(marks.length > 5);
  for (const s of all.shapes) assertShape(s, bars);
  for (const cut of [900, 1500]) assert.deepEqual(run(bars.slice(0, cut), { showDivergence: true }).shapes.map((s) => [s.i, s.kind]), marks.filter(([i]) => i < cut - 1));
  // on a higher calculation timeframe the marks land on chart candles too
  for (const s of run(bars, { showDivergence: true, timeframe: "5m" }).shapes) assertShape(s, bars);
});

const fired = (id, bars, inputs) => {
  const def = INDICATORS[id], result = def.compute({ bars, inputs, tick: 1, symbol: "NQZ6", chartTf: 60 });
  return bars.flatMap((_, i) => def.alerts.filter((a) => a.when(result, bars, i)).map((a) => `${i} ${a.id}`));
};

test("Donchian alerts compare with the channel before the candle, once per run of new highs", () => {
  const bars = [bar(0, 10, 20), bar(1, 11, 19), bar(2, 12, 22), bar(3, 13, 24), bar(4, 14, 23), bar(5, 9, 15, 10)];
  // period 2: highs so far 20, 22, 24, 24; lows 10, 11, 12, 13. Candle 2 breaks 20, candle 3 breaks 22 again.
  // Middles from candle 1: 15, 16.5, 18, 18.5, 16; closes: 15, 17, 18.5, 18.5, 10.
  assert.deepEqual(fired("donchian", bars, { period: 2 }), ["2 new-high", "2 basis-up", "5 new-low", "5 basis-down"]);
});

test("Keltner alerts fire on the candle that crosses, and not before the channel exists", () => {
  // A 2-candle SMA, and a true range of 2 on quiet candles.
  const flat = (i, c) => bar(i, c - 1, c + 1, c);
  const bars = [flat(0, 100), flat(1, 100), flat(2, 100), flat(3, 120), flat(4, 120), flat(5, 100)];
  const inputs = { period: 2, multiplier: 0.4, useEma: false, bandStyle: "True Range" };
  // Candle 3: middle 110, true range 21, upper 118.4 -> above. Candle 4: middle 120, range 2, upper 120.8 -> inside.
  // Candle 5: middle 110, true range 21, lower 101.6 -> below.
  assert.deepEqual(fired("keltner", bars, inputs), ["3 above-upper", "3 basis-up", "4 back-inside", "5 below-lower", "5 basis-down"]);
  assert.deepEqual(fired("keltner", bars.slice(0, 1), inputs), []);
});

test("every alert condition has a unique id and a plain label, and copes with an empty chart", () => {
  for (const id of ["keltner", "donchian"]) {
    const { alerts } = INDICATORS[id];
    assert.equal(new Set(alerts.map((a) => a.id)).size, alerts.length);
    for (const a of alerts) assert.ok(a.label.length > 5);
    assert.deepEqual(fired(id, [], {}), []);
  }
});
