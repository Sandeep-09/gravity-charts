// Budget: all indicators on 5,000 bars (and their 40,000-print tape) in under 200 ms total.
import test from "node:test";
import assert from "node:assert/strict";
import { INDICATORS } from "../index.js";
import { synth } from "./synth.mjs";

test("all indicators on 5,000 bars in < 200 ms", () => {
  const { bars, trades, tick } = synth(5000);
  const runAll = () => {
    const t0 = performance.now();
    for (const def of Object.values(INDICATORS)) def.compute({ bars, inputs: {}, tick, trades, symbol: "NQZ6" });
    return performance.now() - t0;
  };
  const cold = runAll(); // first run includes JIT warm-up
  const warm = Math.min(runAll(), runAll(), runAll());
  console.log(`# all ${Object.keys(INDICATORS).length} indicators, 5000 bars: cold ${cold.toFixed(1)} ms, warm ${warm.toFixed(1)} ms`);
  assert.ok(warm < 200, `took ${warm.toFixed(1)} ms`);
});
