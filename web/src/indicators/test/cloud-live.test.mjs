import test from "node:test";
import assert from "node:assert/strict";
import { synth } from "./synth.mjs";
import { scanCloudV1 } from "../cloud-v1.js";
import { INDICATORS } from "../index.js";
import { fmtPx } from "../lib/cloud-price.js";

test("Cloud prices retain en-US grouping, rounding, negative zero and tick precision", () => {
  for (let d = 0; d <= 6; d++) {
    for (const value of [-0, 0, -1200.125, 1.005, 24000.75, 0.000001, NaN, Infinity]) {
      const expected = Number.isFinite(value) ?
        value.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }) : "—";
      assert.equal(fmtPx(value, d), expected);
    }
  }
});

test("Cloud live ticks match an independent scan across anchors, periods, sources and exchanges", () => {
  for (const [symbol, start, source, vwapAnchor] of [
    ["NQZ6", Date.UTC(2026, 9, 18, 22) - 499 * 60000, "close", "Session"],
    ["NIFTY", Date.UTC(2026, 10, 3, 1), "hlc3", "Week"],
    ["GCZ6", Date.UTC(2026, 10, 1, 3), "ohlc4", "Month"],
    ["NQZ6", Date.UTC(2026, 10, 1, 3), "volume", "Continuous"],
  ]) {
    const { bars, tick } = synth(500, { start });
    const inputs = { source, vwapAnchor, smoothPeriod: 4, atrPeriod: 7, ema10Period: 11, cloudSlowPeriod: 87 };
    const scan = arr => scanCloudV1(arr, inputs, tick, symbol);
    const initial = scan(bars);
    initial.series.s60[100] = -999;
    initial.atrArr[300] = 999;
    if (initial.signals.length) initial.signals[0].reasons[0] = 'edited';
    for (const v of [0, 100, 536.5]) {
      const live = bars.at(-1);
      live.v = v; live.h += 1; live.l -= 2; live.c -= 0.5;
      assert.deepEqual(scan(bars), scan(bars.slice()));
    }
  }
});

test("Cloud updates rebuild on history edits, rollover, settings and symbol changes", () => {
  const { bars, tick } = synth(500);
  let symbol = "NQZ6";
  const inputs = {};
  const check = () => assert.deepEqual(scanCloudV1(bars, inputs, tick, symbol), scanCloudV1(bars.slice(), inputs, tick, symbol));
  check();
  for (const field of ["t", "o", "h", "l", "c", "v"]) {
    bars[205][field] += 12; check();
  }
  inputs.ema20Period = 19; check();
  symbol = "NIFTY"; check();
  bars.at(-1).t += 60000; check();
  bars.push({ ...bars.at(-1), t: bars.at(-1).t + 60000 }); check();
  bars.shift(); check();
  bars.at(-1).h = NaN; check();
});

test("T5 retains live and revised flow data even with unchanged historical OHLCV", () => {
  const { bars, tick } = synth(500);
  const ctx = { tick, symbol: "NQZ6", chartTf: 60, inputs: { useMinAtr: false, useHtfTrend: false, cvdMode: 'Off' } };
  const scan = bars => INDICATORS.cloudt5.compute({ ...ctx, bars });
  scan(bars);
  bars[300].bv = 20000;
  bars.at(-1).sv = 4000;
  bars.at(-1).c += tick;
  assert.deepEqual(scan(bars), scan(bars.slice()));
});
