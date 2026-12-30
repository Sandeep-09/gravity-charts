import test from "node:test";
import assert from "node:assert/strict";
import { INDICATORS } from "../index.js";
import {
  scanCloudV2,
  analyzeOrderBook,
  analyzeFootprintBar,
  analyzeVolumeProfile,
  computeHtfTrendSeries,
} from "../cloud-v2.js";
import { synth } from "./synth.mjs";

function makeBar(t, o, h, l, c, v = 1000, bv = 550, sv = 450, fp = null) {
  const b = { t, o, h, l, c, v, bv, sv };
  if (fp) b.fp = fp;
  return b;
}

/** Build a clean bullish trend with prior impulse above 3x Cloud, pullback into Cloud, and Cloud-Touch trigger at bar 85. */
function buildCloudRetestScenario(t0, {
  atrScale = 4.0,
  triggerPattern = "HAMMER", // "HAMMER" | "DOJI" | "WIDE"
  nextBreaksHigh = true,
  bv = 820,
  sv = 180,
  fp85 = null,
} = {}) {
  const bars = [];
  let px = 3600;
  // 78 bars of steady uptrend so 3x Cloud (30/60) is green and cleanly below price
  for (let i = 0; i < 78; i++) {
    const o = px;
    px += 0.9;
    bars.push(makeBar(t0 + i * 300000, o, px + atrScale * 0.45, o - atrScale * 0.45, px, 900, 520, 380));
  }
  const impulseHigh = px + 6;
  // Strong impulse bar at 78..81 creating clear Swing High above Cloud
  for (let i = 78; i < 82; i++) {
    const o = px;
    px += 2.2;
    bars.push(makeBar(t0 + i * 300000, o, px + 1.0, o - 0.5, px, 1200, 750, 450));
  }
  // Pullback 3 bars (82..84) down right onto the 3x Cloud top
  for (let i = 82; i < 85; i++) {
    const o = px;
    px -= 5.8;
    bars.push(makeBar(t0 + i * 300000, o, o + 0.5, px - 1.0, px, 800, 320, 480));
  }
  // Bar 85: Cloud-Touch trigger candle right around px (touches Cloud top ~3661 and closes cleanly above)
  const base = px;
  let b85;
  if (triggerPattern === "DOJI") {
    b85 = makeBar(t0 + 85 * 300000, base + 3.0, base + 6.0, base - 0.2, base + 3.2, bv + sv, bv, sv, fp85);
  } else if (triggerPattern === "WIDE") {
    b85 = makeBar(t0 + 85 * 300000, base + 1.0, base + 15.0, base - 1.0, base + 14.5, bv + sv, bv, sv, fp85);
  } else {
    // Tight Bullish Hammer touching Cloud and closing cleanly above Cloud & EMA20
    b85 = makeBar(t0 + 85 * 300000, base + 7.5, base + 9.2, base - 0.5, base + 8.9, bv + sv, bv, sv, fp85);
  }
  bars.push(b85);

  // Bar 86: either breaks trigger High + tick (fills Buy-Stop) or stays inside (no fill, like Dec 2 20:00)
  const b86 = nextBreaksHigh
    ? makeBar(t0 + 86 * 300000, b85.c, b85.h + 3.0, b85.c - 0.5, b85.h + 2.2, 1400, 900, 500)
    : makeBar(t0 + 86 * 300000, b85.c, b85.h - 0.2, b85.l - 1.5, b85.l - 1.0, 900, 350, 550);
  bars.push(b86);
  // Bar 87: forming bar
  bars.push(makeBar(t0 + 87 * 300000, b86.c, b86.c + 2, b86.c - 1, b86.c + 1, 700, 400, 300));
  return { bars, impulseHigh };
}

function makeHtfBars(endMs, dir = 1) {
  const out = [];
  let px = 3550;
  const start = Math.floor(endMs / 3600000) * 3600000 - 70 * 3600000;
  for (let i = 0; i < 70; i++) {
    const o = px;
    px += dir * 2.5;
    out.push({ t: start + i * 3600000, o, h: Math.max(o, px) + 1, l: Math.min(o, px) - 1, c: px, v: 5000 });
  }
  return out;
}

test("CLOUD V 1.0, CLOUD V 2.0, and CLOUD T5 all coexist with tuned defaults", () => {
  assert.equal(INDICATORS.cloudv1.title, "CLOUD V 1.0");
  assert.equal(INDICATORS.cloudv2.title, "CLOUD V 2.0");
  assert.equal(INDICATORS.cloudt5.title, "CLOUD T5");
  assert.deepEqual(INDICATORS.cloudv2.needs, ["bars", "footprint", "book", "htfBars"]);
  assert.equal(INDICATORS.cloudv2.inputs.find((x) => x.name === "enableCloudRetest")?.default, true);
  assert.equal(INDICATORS.cloudv2.inputs.find((x) => x.name === "requireStopTrigger")?.default, true);
  assert.equal(INDICATORS.cloudv2.inputs.find((x) => x.name === "onlyTightOrHammer")?.default, true);
  assert.equal(INDICATORS.cloudv2.inputs.find((x) => x.name === "useHtfTrend")?.default, true);
  assert.equal(INDICATORS.cloudt5.inputs.find((x) => x.name === "cvdMode")?.default, "Strict Filter");

  const { bars, tick } = synth(600);
  const res = INDICATORS.cloudv2.compute({ bars, inputs: {}, tick, symbol: "GCG7", chartTf: 300 });
  assert.deepEqual(res.plots.map((p) => p.id), ["e10", "e20", "s30", "s60", "vwap"]);
  assert.equal(res.fills.length, 1);
  assert.equal(res.table.rows[0][0], "CLOUD V 2.0");
});

test("CLOUD V 2.0 executes Sandeep Cloud-Touch Retest: Stop-Entry, Skip Doji, Skip Wide SL, TP1 Swing & Orderflow", () => {
  const activeBar85 = Date.UTC(2026, 11, 10, 15, 0); // 10:00 EST
  const htfBull = { 3600: makeHtfBars(activeBar85, 1) };
  const htfBear = { 3600: makeHtfBars(activeBar85, -1) };

  // 1. Valid Cloud-Touch Hammer + Stop-Entry triggered + Initiative Delta -> accepted with TP1 Swing
  const { bars } = buildCloudRetestScenario(activeBar85 - 85 * 300000, { triggerPattern: "HAMMER", nextBreaksHigh: true, bv: 820, sv: 180 });
  const okRes = scanCloudV2(bars, {}, { tick: 0.1, symbol: "GCG7", chartTf: 300, htfBars: htfBull });
  const sig = okRes.signals.find((s) => s.i === 85);
  assert.ok(sig, `Expected Cloud Retest Hammer at bar 85, got: ${JSON.stringify(okRes.signals.map((x) => [x.i, x.badge]))}`);
  assert.equal(sig.kind, "RETEST");
  assert.equal(sig.pattern, "HAMMER");
  assert.ok(sig.entry >= bars[85].h, "Stop-entry must fill at or above trigger bar High");
  assert.ok(sig.sl < bars[85].l, "Tight SL must sit at trigger candle Low - tick");
  assert.ok(sig.tooltip.includes("TP1 Swing:") && sig.tooltip.includes("Initiative Delta"));

  // 2. Non-triggered Stop-Order (like Dec 2 20:00) -> NO FILL (skipped!)
  const { bars: noTrigBars } = buildCloudRetestScenario(activeBar85 - 85 * 300000, { triggerPattern: "HAMMER", nextBreaksHigh: false });
  const noTrigRes = scanCloudV2(noTrigBars, {}, { tick: 0.1, symbol: "GCG7", chartTf: 300, htfBars: htfBull });
  assert.equal(noTrigRes.signals.some((s) => s.i === 85), false, "Non-triggered stop order must NOT fire");

  // 3. Doji candle (like Dec 2 11:35) -> SKIPPED!
  const { bars: dojiBars } = buildCloudRetestScenario(activeBar85 - 85 * 300000, { triggerPattern: "DOJI", nextBreaksHigh: true });
  const dojiRes = scanCloudV2(dojiBars, {}, { tick: 0.1, symbol: "GCG7", chartTf: 300, htfBars: htfBull });
  assert.equal(dojiRes.signals.some((s) => s.i === 85), false, "Doji candle must be skipped");

  // 4. Giant wide candle (like Dec 2 11:25) -> SKIPPED when onlyTightOrHammer is true!
  const { bars: wideBars } = buildCloudRetestScenario(activeBar85 - 85 * 300000, { triggerPattern: "WIDE", nextBreaksHigh: true });
  const wideRes = scanCloudV2(wideBars, {}, { tick: 0.1, symbol: "GCG7", chartTf: 300, htfBars: htfBull });
  assert.equal(wideRes.signals.some((s) => s.i === 85), false, "Wide candle (>1.2 ATR non-hammer) must be skipped");

  // 5. Counter 1H HTF trend -> BLOCKED!
  const bearRes = scanCloudV2(bars, {}, { tick: 0.1, symbol: "GCG7", chartTf: 300, htfBars: htfBear });
  assert.equal(bearRes.signals.some((s) => s.i === 85), false, "Counter 1H trend must be blocked");

  // 6. Opposing L3 Whale Wall (75 lots within 200t) -> BLOCKED!
  const entryPt = Math.round(sig.entry / 0.1);
  const heatWall = [{ t: bars[85].t, b: [[entryPt - 1, 8]], a: [[entryPt + 1, 5], [entryPt + 30, 75]] }];
  const wallRes = scanCloudV2(bars, {}, { tick: 0.1, symbol: "GCG7", chartTf: 300, htfBars: htfBull, heat: heatWall });
  assert.equal(wallRes.signals.some((s) => s.i === 85), false, "Opposing 75-lot L3 whale wall must block");
  assert.equal(wallRes.blockedSignals[0]?.blockReason, "WALL");
});

test("CLOUD V 2.0 flags ARMED stop-order on latest closed bar", () => {
  const activeBar85 = Date.UTC(2026, 11, 10, 15, 0);
  const htfBull = { 3600: makeHtfBars(activeBar85, 1) };
  const { bars } = buildCloudRetestScenario(activeBar85 - 85 * 300000, { triggerPattern: "HAMMER", nextBreaksHigh: false });
  // Trim so bar 85 is the latest closed bar (n-2) and bar 86 is forming bar still inside trigger range
  const liveBars = bars.slice(0, 86);
  liveBars.push(makeBar(activeBar85 + 300000, bars[85].c, bars[85].h - 0.2, bars[85].c - 0.5, bars[85].c + 0.1, 200, 120, 80));
  const res = scanCloudV2(liveBars, {}, { tick: 0.1, symbol: "GCG7", chartTf: 300, htfBars: htfBull });
  const armed = res.signals.find((s) => s.i === 85);
  assert.ok(armed && armed.armed === true && armed.badge.includes("BUY STOP"), `Expected ARMED stop order on latest closed bar, got: ${JSON.stringify(armed)}`);
});

test("analyzeOrderBook, analyzeFootprintBar, analyzeVolumeProfile & computeHtfTrendSeries handle edge cases", () => {
  assert.equal(analyzeOrderBook(null, 3700, 1, 0.1), null);
  assert.equal(analyzeFootprintBar(null, 1, 0.1).hasFp, false);
  assert.equal(analyzeVolumeProfile([], 0, 3700, 3700, 1, 0.1), null);
  assert.equal(computeHtfTrendSeries([], {}).fast.length, 0);
});
