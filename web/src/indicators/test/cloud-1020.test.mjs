import test from "node:test";
import assert from "node:assert/strict";
import { INDICATORS } from "../index.js";
import { cloud1020Series } from "../cloud-1020.js";
import { alpha } from "../lib/color.js";
import { ema } from "../lib/math.js";

const M = 60000;
const COLORS = { bullColor: "#00FF8F", bearColor: "#FF4C4C", vwapColor: "#989AA4" };
const run = (ctx) => INDICATORS.cloud1020.compute({ tick: 0.25, symbol: "NQZ6", ...ctx, inputs: { ...COLORS, ...ctx.inputs } });
const bar = (t, o, h, l, c, v = 10) => ({ t, o, h, l, c, v, bv: v / 2, sv: v / 2, n: 1 });
const plot = (res, id) => res.plots.find((p) => p.id === id);

function assertSeriesClose(actual, expected, eps = 1e-9) {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i++) {
    if (Number.isNaN(expected[i])) assert.ok(Number.isNaN(actual[i]), `[${i}] expected NaN, got ${actual[i]}`);
    else assert.ok(Math.abs(actual[i] - expected[i]) <= eps, `[${i}] expected ${expected[i]}, got ${actual[i]}`);
  }
}

test("Cloud 10/20 matches exact EMA 10/20, double-smoothed 30/60 cloud and directional fill flip", () => {
  const start = Date.UTC(2026, 9, 20, 22, 0);
  // Rise cleanly to establish s30 > s60, then fall sharply so s30 crosses below s60.
  const closes = Array.from({ length: 120 }, (_, i) => (i < 75 ? 100 + i * 2 : 248 - (i - 75) * 6));
  const bars = closes.map((c, i) => bar(start + i * M, c - 0.5, c + 1, c - 1, c, 100));

  const res = run({ bars });
  const src = Float64Array.from(closes);
  const exp10 = ema(src, 10);
  const exp20 = ema(src, 20);
  const exp30 = ema(ema(src, 30), 2);
  const exp60 = ema(ema(src, 60), 2);

  const p10 = plot(res, "e10");
  const p20 = plot(res, "e20");
  const p30 = plot(res, "s30");
  const p60 = plot(res, "s60");
  assert.ok(p10 && p20 && p30 && p60);
  assert.equal(p30.priceLabel, false);
  assert.equal(p60.priceLabel, false);
  assert.equal(p30.visible, true);
  assert.equal(p60.visible, true);

  assertSeriesClose(p10.values, exp10);
  assertSeriesClose(p20.values, exp20);
  assertSeriesClose(p30.values, exp30);
  assertSeriesClose(p60.values, exp60);

  // Warm-up check: ema(ema(c, 30), 2) seeds at bar 30; ema(ema(c, 60), 2) seeds at bar 60.
  assert.ok(Number.isNaN(p30.values[29]) && Number.isFinite(p30.values[30]));
  assert.ok(Number.isNaN(p60.values[59]) && Number.isFinite(p60.values[60]));

  const bullFill = alpha("#00FF8F", 20);
  const bearFill = alpha("#FF4C4C", 20);
  assert.equal(res.fills.length, 1);
  const fill = res.fills[0];
  assert.equal(fill.from, "s30");
  assert.equal(fill.to, "s60");
  assert.equal(fill.color, bullFill);
  assert.equal(fill.colors.length, bars.length);

  let sawBull = false;
  let sawBearAfterWarmup = false;
  for (let i = 0; i < bars.length; i++) {
    const expectedColor = exp30[i] > exp60[i] ? bullFill : bearFill;
    assert.equal(fill.colors[i], expectedColor, `fill color at ${i}`);
    if (exp30[i] > exp60[i]) sawBull = true;
    if (i >= 60 && exp30[i] <= exp60[i]) sawBearAfterWarmup = true;
  }
  assert.ok(sawBull, "expected bullish cloud region");
  assert.ok(sawBearAfterWarmup, "expected bearish cloud flip after sharp reversal");

  // Exact equality (s30 === s60) uses the bearish fill (s30 <= s60).
  const flatBars = Array.from({ length: 65 }, (_, i) => bar(start + i * M, 200, 200, 200, 200, 50));
  const flatRes = run({ bars: flatBars });
  assert.equal(flatRes.fills[0].colors[64], bearFill);

  // Direct series helper honors custom source and periods.
  const direct = cloud1020Series(bars, { source: "hlc3", ema10Period: 5, ema20Period: 8, cloudFastPeriod: 12, cloudSlowPeriod: 24, smoothPeriod: 3 });
  assert.equal(direct.e10.length, bars.length);
  assert.ok(Number.isFinite(direct.s60[25]));
});

test("Cloud 10/20 anchors session VWAP and breaks on CME 18:00 ET, NSE 09:15 IST and zero-volume NIFTY_SPOT", () => {
  // CME Globex 18:00 EDT session transition (22:00 UTC in October).
  const cmeOpen = Date.UTC(2026, 9, 20, 22, 0);
  const cmeBars = [
    bar(cmeOpen - 2 * M, 100, 103, 97, 100, 2), // hlc3 = 100
    bar(cmeOpen - M, 102, 108, 102, 108, 2),   // hlc3 = 106; this session's open is not loaded, so no VWAP
    bar(cmeOpen, 110, 113, 107, 110, 1),       // hlc3 = 110 -> reset at index 2
    bar(cmeOpen + M, 120, 123, 117, 120, 3),   // hlc3 = 120 -> (110 + 360) / 4 = 117.5
  ];
  const cmeRes = run({ bars: cmeBars, symbol: "NQZ6" });
  const cmeVwap = plot(cmeRes, "vwap");
  assertSeriesClose(cmeVwap.values, [NaN, NaN, 110, 117.5]);
  assert.deepEqual(cmeVwap.breaks, [2]);
  assert.equal(cmeVwap.color, alpha("#989AA4", 75));

  // NSE 09:15 IST session transition (03:45 UTC).
  const nseOpen = Date.parse("2026-10-23T09:15:00+05:30");
  const nseBars = [
    bar(nseOpen - 2 * M, 25000, 25010, 24990, 25000, 10), // hlc3 = 25000
    bar(nseOpen - M, 25010, 25020, 25000, 25010, 10),     // hlc3 = 25010, open not loaded
    bar(nseOpen, 25100, 25130, 25070, 25100, 4),          // hlc3 = 25100 -> reset at index 2
    bar(nseOpen + M, 25140, 25170, 25110, 25140, 6),      // hlc3 = 25140 -> (25100*4 + 25140*6)/10 = 25124
  ];
  const nseRes = run({ bars: nseBars, symbol: "NIFTYV6" });
  const nseVwap = plot(nseRes, "vwap");
  assertSeriesClose(nseVwap.values, [NaN, NaN, 25100, 25124]);
  assert.deepEqual(nseVwap.breaks, [2]);

  // Anchor Week keeps accumulating across a mid-week session rollover where Session resets.
  const monSession = Date.UTC(2026, 9, 18, 22, 0); // Sun 18:00 EDT opens Mon session
  const tueSession = Date.UTC(2026, 9, 19, 22, 0); // Mon 18:00 EDT opens Tue session (same week)
  const weekBars = [
    bar(monSession, 100, 100, 100, 100, 2),
    bar(tueSession, 110, 110, 110, 110, 2),
  ];
  assert.deepEqual(plot(run({ bars: weekBars, symbol: "NQZ6", inputs: { vwapAnchor: "Session" } }), "vwap").breaks, [1]);
  const weekVwap = plot(run({ bars: weekBars, symbol: "NQZ6", inputs: { vwapAnchor: "Week" } }), "vwap");
  assert.deepEqual(weekVwap.breaks, []);
  assertSeriesClose(weekVwap.values, [100, 105]);

  // Zero-volume index bars (NIFTY_SPOT): VWAP stays NaN without throwing while EMAs and cloud compute.
  const spotBars = Array.from({ length: 70 }, (_, i) => {
    const t = nseOpen - 5 * M + i * M;
    const p = 24000 + i * 2;
    return bar(t, p, p + 5, p - 5, p, 0);
  });
  const spotRes = run({ bars: spotBars, symbol: "NIFTY_SPOT" });
  const spotVwap = plot(spotRes, "vwap");
  assert.ok(spotVwap.values.every(Number.isNaN));
  assert.deepEqual(spotVwap.breaks, [5]);
  assert.ok(Number.isFinite(plot(spotRes, "e10").values.at(-1)));
  assert.ok(Number.isFinite(plot(spotRes, "e20").values.at(-1)));
  assert.ok(Number.isFinite(plot(spotRes, "s30").values.at(-1)));
  assert.ok(Number.isFinite(plot(spotRes, "s60").values.at(-1)));
});

test("Cloud 10/20 on higher timeframe preserves Float64Array values and remaps VWAP breaks", () => {
  const cmeOpen = Date.UTC(2026, 9, 20, 22, 0);
  // Three 5-minute buckets on 1-minute bars: bucket 0 before 18:00 ET, buckets 1 and 2 in new session.
  const start = cmeOpen - 5 * M;
  const bars = Array.from({ length: 15 }, (_, i) => {
    const p = 100 + i;
    return bar(start + i * M, p, p + 1, p - 1, p, 10 + i);
  });

  const res = run({
    bars,
    chartTf: 60,
    symbol: "NQZ6",
    inputs: {
      timeframe: "5m",
      ema10Period: 2,
      ema20Period: 3,
      cloudFastPeriod: 2,
      cloudSlowPeriod: 3,
      smoothPeriod: 1,
    },
  });

  for (const p of res.plots) {
    assert.ok(p.values instanceof Float64Array, `${p.id} values should remain Float64Array`);
    assert.equal(p.values.length, bars.length);
  }

  const vw = plot(res, "vwap");
  // Bucket 0 closes at index 4; bucket 1 (first bar of new session) closes at index 9.
  assert.deepEqual(vw.breaks, [9]);
  // Before first closed 5m bucket (indices 0..3), values are NaN.
  assert.ok(vw.values.slice(0, 4).every(Number.isNaN));
  // Bucket 1 aggregates bars 5..9: o=105, h=110, l=104, c=109 -> hlc3 = (110 + 104 + 109) / 3.
  const bucket1Hlc3 = (110 + 104 + 109) / 3;
  assert.ok(Math.abs(vw.values[9] - bucket1Hlc3) < 1e-9);
  assert.equal(vw.values[10], vw.values[9]);

  // An unclosed trailing bucket with waitForClose: true drops unmapped breaks cleanly.
  const partialClosedRes = run({
    bars: bars.slice(0, 8), // bucket 0 closed at 4; bucket 1 partial at 5..7
    chartTf: 60,
    symbol: "NQZ6",
    inputs: { timeframe: "5m", waitForClose: true },
  });
  assert.deepEqual(plot(partialClosedRes, "vwap").breaks, []);

  // With waitForClose: false, only the trailing live bar (index 7) exposes the partial bucket so earlier bars never look ahead.
  const partialLiveRes = run({
    bars: bars.slice(0, 8),
    chartTf: 60,
    symbol: "NQZ6",
    inputs: { timeframe: "5m", waitForClose: false },
  });
  assert.deepEqual(plot(partialLiveRes, "vwap").breaks, [7]);
});

test("Cloud 10/20 layer toggles, registry metadata and empty/short bar edge cases", () => {
  const def = INDICATORS.cloud1020;
  assert.equal(def.group, "Moving Averages");
  assert.equal(def.position, "overlay");
  assert.equal(def.title, "Cloud 10/20");

  const start = Date.UTC(2026, 9, 20, 22, 0);
  const bars = Array.from({ length: 70 }, (_, i) => bar(start + i * M, 100 + i, 101 + i, 99 + i, 100 + i, 10));

  const noEmas = run({ bars, inputs: { showEmas: false } });
  assert.equal(plot(noEmas, "e10"), undefined);
  assert.equal(plot(noEmas, "e20"), undefined);
  assert.ok(plot(noEmas, "s30") && plot(noEmas, "s60") && plot(noEmas, "vwap"));

  const cloudNoLines = run({ bars, inputs: { showCloudLines: false, showCloud: true } });
  assert.equal(plot(cloudNoLines, "s30").visible, false);
  assert.equal(plot(cloudNoLines, "s60").visible, false);
  assert.equal(cloudNoLines.fills.length, 1);

  const linesNoCloud = run({ bars, inputs: { showCloud: false, showCloudLines: true } });
  assert.equal(plot(linesNoCloud, "s30").visible, true);
  assert.equal(plot(linesNoCloud, "s60").visible, true);
  assert.equal(linesNoCloud.fills.length, 0);

  const zeroOpacityCloud = run({ bars, inputs: { showCloud: true, cloudOpacity: 0 } });
  assert.equal(zeroOpacityCloud.fills.length, 0);

  const noVwap = run({ bars, inputs: { showVwap: false } });
  assert.equal(plot(noVwap, "vwap"), undefined);

  const allHidden = run({ bars, inputs: { showEmas: false, showCloud: false, showCloudLines: false, showVwap: false } });
  assert.equal(allHidden.plots.length, 0);
  assert.equal(allHidden.fills.length, 0);
  assert.equal(allHidden.status, "All Cloud 10/20 layers hidden");

  const empty = run({ bars: [] });
  assert.deepEqual(empty, { plots: [], fills: [], levels: [], shapes: [] });

  const short = run({ bars: bars.slice(0, 3) });
  assert.equal(short.plots.length, 5);
  assert.ok(plot(short, "e10").values.every(Number.isNaN));
  assert.ok(plot(short, "s60").values.every(Number.isNaN));
  assert.ok(plot(short, "vwap").values.every(Number.isFinite));
});
