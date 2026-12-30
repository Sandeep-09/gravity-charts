import test from "node:test";
import assert from "node:assert/strict";
import { INDICATORS } from "../index.js";
import { scanCloudV1 } from "../cloud-v1.js";
import { synth } from "./synth.mjs";

function makeBar(t, o, h, l, c, v = 1000) {
  return { t, o, h, l, c, v };
}

test("CLOUD V 1.0 registry metadata and default plots", () => {
  const def = INDICATORS.cloudv1;
  assert.ok(def, "cloudv1 registered");
  assert.equal(def.title, "CLOUD V 1.0");
  assert.equal(def.group, "Moving Averages");
  assert.equal(def.position, "overlay");

  const { bars, tick } = synth(600);
  const res = def.compute({ bars, inputs: {}, tick, symbol: "NIFTY" });
  const ids = res.plots.map((p) => p.id);
  assert.deepEqual(ids, ["e10", "e20", "s30", "s60", "vwap"]);
  assert.equal(res.fills.length, 1);
  assert.ok(res.table && res.table.rows.length >= 4);
  for (const s of res.shapes) {
    assert.ok(Number.isInteger(s.i) && s.i >= 0 && s.i < bars.length);
    assert.ok(Number.isFinite(s.price));
    assert.ok(typeof s.tooltip === "string" && s.tooltip.includes("CLOUD V 1.0"));
    assert.ok(s.tooltip.includes("Entry:") && s.tooltip.includes("SL:") && s.tooltip.includes("CTC"));
  }
});

test("CLOUD V 1.0 detects Cluster Expansion with full hover reasoning and no forming-bar repaint", () => {
  const t0 = Date.UTC(2026, 9, 15, 3, 45);
  const bars = [];
  // 75 bars of steady gentle drift so 10/20 and 30/60 (60-bar warmup) coil tightly
  let px = 25000;
  for (let i = 0; i < 75; i++) {
    px += i % 2 === 0 ? 1 : -0.5;
    bars.push(makeBar(t0 + i * 300000, px - 2, px + 5, px - 5, px + 1, 800));
  }
  const basePx = px;
  // 10 bars of tight cluster coil right around basePx
  for (let i = 75; i < 85; i++) {
    const o = basePx + (i % 2 ? 1 : -1);
    const c = basePx + (i % 2 ? -0.5 : 0.5);
    bars.push(makeBar(t0 + i * 300000, o, basePx + 4, basePx - 4, c, 900));
  }
  // Strong breakout candle (index 85) + 1 live forming bar (index 86)
  bars.push(makeBar(t0 + 85 * 300000, basePx, basePx + 18, basePx - 1, basePx + 16, 2400));
  bars.push(makeBar(t0 + 86 * 300000, basePx + 16, basePx + 24, basePx + 14, basePx + 20, 1200));

  const { signals } = scanCloudV1(bars, { useVwapFilter: false }, 0.05, "NIFTY");
  const cl = signals.find((s) => s.kind === "CLUSTER" && s.dir === 1 && s.i === 85);
  assert.ok(cl, `Expected bullish CLUSTER signal at bar 85, got: ${JSON.stringify(signals.map((s) => [s.i, s.kind, s.dir]))}`);
  assert.ok(cl.sl < cl.entry && cl.tp > cl.ctc && cl.ctc > cl.entry);
  assert.ok(cl.tooltip.includes("Low->High volatility shift"));
  assert.equal(signals.some((s) => s.i === bars.length - 1), false, "never triggers on live forming bar");
});

test("CLOUD V 1.0 detects 5m/15m Bull Trap (Short) off bearish 3x Cloud", () => {
  const t0 = Date.UTC(2026, 9, 15, 3, 45);
  const bars = [];
  // 80 bars of steady downtrend so 30/60 cloud sits cleanly above 10/20 EMAs
  let px = 26400;
  for (let i = 0; i < 80; i++) {
    const o = px;
    px -= 10;
    bars.push(makeBar(t0 + i * 300000, o, o + 4, px - 4, px, 1000));
  }
  // Fakeout above 10/20 EMA into the 3x Cloud (bars 80-82), then strong bearish close back below 10/20 (bar 83)
  bars.push(makeBar(t0 + 80 * 300000, px, px + 80, px - 5, px + 70, 1100));
  bars.push(makeBar(t0 + 81 * 300000, px + 70, px + 190, px + 65, px + 150, 1200));
  bars.push(makeBar(t0 + 82 * 300000, px + 150, px + 260, px + 110, px + 120, 1300)); // tags bearish 3x cloud and stalls
  bars.push(makeBar(t0 + 83 * 300000, px + 120, px + 125, px - 40, px - 30, 2200));   // closes sharply below 10/20
  bars.push(makeBar(t0 + 84 * 300000, px - 30, px - 20, px - 60, px - 50, 900));      // forming bar

  const { signals } = scanCloudV1(bars, { useVwapFilter: false, magnetAtrMult: 3.0 }, 0.05, "NIFTY");
  const trap = signals.find((s) => s.kind === "TRAP" && s.dir === -1);
  assert.ok(trap, `Expected bearish TRAP signal, got: ${JSON.stringify(signals.map((s) => [s.i, s.kind, s.dir]))}`);
  assert.ok(trap.tooltip.includes("Bull Trap") && trap.tooltip.includes("3x Cloud"));
  assert.ok(trap.sl > trap.entry && trap.tp < trap.ctc && trap.ctc < trap.entry);
});

test("CLOUD V 1.0 detects Trend Fading Reversal targeting 100% impulse origin", () => {
  const t0 = Date.UTC(2026, 9, 15, 3, 45);
  const bars = [];
  // Warmup flat (70 bars to clear 60-bar cloud EMA warmup)
  for (let i = 0; i < 70; i++) bars.push(makeBar(t0 + i * 300000, 25000, 25006, 24994, 25000, 800));
  // Strong 14-bar rally from 25000 -> 25280
  let px = 25000;
  for (let i = 70; i < 84; i++) {
    const o = px;
    px += 20;
    bars.push(makeBar(t0 + i * 300000, o, px + 3, o - 2, px, 1500));
  }
  // 6 bars sideways exhaustion near 25280 (range 25270..25290) so EMAs flatten
  for (let i = 84; i < 90; i++) {
    const o = 25280 + (i % 2 ? 3 : -3);
    const c = 25280 + (i % 2 ? -3 : 3);
    bars.push(makeBar(t0 + i * 300000, o, 25290, 25270, c, 900));
  }
  // Breakdown below exhaustion swing low (25270) & 10/20 EMAs
  bars.push(makeBar(t0 + 90 * 300000, 25276, 25278, 25220, 25224, 2200));
  bars.push(makeBar(t0 + 91 * 300000, 25224, 25230, 25210, 25215, 1000));

  const { signals } = scanCloudV1(bars, { useVwapFilter: false, enableCluster: false, enablePullback: false, enableTrap: false }, 0.05, "NIFTY");
  const fade = signals.find((s) => s.kind === "FADE" && s.dir === -1);
  assert.ok(fade, `Expected bearish FADE signal, got: ${JSON.stringify(signals.map((s) => [s.i, s.kind, s.dir]))}`);
  assert.ok(fade.tp <= 25020, `Expected origin target near 25000, got ${fade.tp}`);
  assert.ok(fade.tooltip.includes("100% Trend-Origin Target"));
});
