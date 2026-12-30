// Every average type a settings form offers must be calculated as that type.
import test from "node:test";
import assert from "node:assert/strict";
import { INDICATORS } from "../index.js";
import { SMOOTHING_TYPES } from "../lib/common.js";
import { ema, hullMa, movingAverage, rma, sma, vwma, wma } from "../lib/math.js";
import { hullMa as exportedHull } from "../moving-averages.js";
import { synth } from "./synth.mjs";

const { bars, tick } = synth(300);
const close = Float64Array.from(bars, b => b.c), vol = Float64Array.from(bars, b => b.v);
const same = (a, b) => assert.deepEqual([...a], [...b]);
const expected = {
  SMA: sma(close, 50), EMA: ema(close, 50), WMA: wma(close, 50), RMA: rma(close, 50),
  VWMA: vwma(close, vol, 50), HMA: hullMa(close, 50),
};

test("MA Ribbon draws the chosen average for every type it offers", () => {
  const options = INDICATORS.maribbon.inputs.find(i => i.name === "type").options;
  assert.deepEqual([...options].sort(), Object.keys(expected).sort());
  for (const type of options) {
    const r = INDICATORS.maribbon.compute({ bars, tick, inputs: { type, fast: 50, slow: 50 } });
    same(r.plots[0].values, expected[type]);
    if (type !== "SMA") assert.notEqual(r.plots[0].values.at(-1), expected.SMA.at(-1), `${type} is not an SMA`);
  }
});

test("the ribbon's HMA is the same line as the HMA indicator", () => {
  const ribbon = INDICATORS.maribbon.compute({ bars, tick, inputs: { type: "HMA", fast: 50, slow: 50 } });
  const single = INDICATORS.hma.compute({ bars, tick, inputs: { period: 50 } });
  same(ribbon.plots[0].values, single.plots[0].values);
  assert.equal(exportedHull, hullMa);
});

test("HMA hand check: a straight line has no lag", () => {
  const out = hullMa(Float64Array.from({ length: 12 }, (_, i) => i), 4);
  assert.ok(Number.isNaN(out[3]));
  // WMA(2) lags 1/3 bar, WMA(4) lags 1: 2(i - 1/3) - (i - 1) = i + 1/3, and the last WMA(2) takes the 1/3 back.
  assert.ok(Math.abs(out[11] - 11) < 1e-9);
});

test("oscillator smoothing offers only averages that exist", () => {
  for (const type of SMOOTHING_TYPES) {
    if (type === "None") continue;
    const name = type === "SMA + Bollinger Bands" ? "SMA" : type;
    same(movingAverage(name, close, 50, vol), expected[name]);
  }
});

test("an unknown average type fails loudly instead of drawing an SMA", () => {
  assert.throws(() => movingAverage("TEMA", close, 5, vol), /Unknown moving average type: TEMA/);
  assert.throws(() => movingAverage(undefined, close, 5, vol), /Unknown moving average type/);
});
