import test from "node:test";
import assert from "node:assert/strict";
import { INDICATORS } from "../index.js";
import { bucketFootprint, defaultRowStepPoints, scanMomentradeSetups, simulateTrade } from "../momentrade.js";

const TF = 300000, T0 = Date.UTC(2026, 9, 19, 14, 0);
const bar = (i, o, h, l, c, v, fp, bv = v / 2) => ({ t: T0 + i * TF, o, h, l, c, v, bv, sv: v - bv, n: 1, fp });
const quiet = (i, p = 100) => bar(i, p, p + 1, p - 1, p, 100, [[p, 50, 50]]);
const quietBars = (n) => Array.from({ length: n }, (_, i) => quiet(i));
const only = (flag) => Object.fromEntries(["enableIdc", "enableKar", "enableAd", "enableUnwind", "enableFbo", "enableImb"].map((k) => [k, k === flag]));
const scan = (bars, flag, extra = {}) => scanMomentradeSetups(bars, 1, "TEST", { rowPoints: 1, ...only(flag), ...extra });

test("footprint rows are bucketed by price step with POC, delta and shade", () => {
  const f = bucketFootprint({ v: 0, fp: [[100, 5, 45], [101, 5, 5], [102, 30, 10], [104, 6, 8], [105, NaN, 2]] }, 1, 2);
  assert.deepEqual(f.rows.map((r) => [r.bot, r.top, r.sell, r.buy, r.shade, r.isPoc]), [
    [100, 102, 10, 50, "dark_green", true], [102, 104, 30, 10, "mid_red", false], [104, 106, 6, 10, "light_green", false],
  ]);
  assert.equal(f.barDelta, 24);
  assert.equal(f.barVol, 116);
});

test("fractional ticks land in the right bucket, and missing footprints are empty", () => {
  for (let k = 1; k < 2000; k++) { // three 0.05 ticks per 0.15 row, so every third tick opens the next row
    const f = bucketFootprint({ v: 2, fp: [[3 * k - 1, 1, 0], [3 * k, 0, 1]] }, 0.05, 0.15);
    assert.deepEqual(f.rows.map((r) => [r.key, r.sell, r.buy]), [[k - 1, 1, 0], [k, 0, 1]]);
  }
  assert.deepEqual(bucketFootprint({ v: 5 }, 1, 1).rows, []);
  assert.equal(bucketFootprint({ v: 9, bv: 6, sv: 3 }, 1, 1).barDelta, 3);
  assert.equal(bucketFootprint({ v: 5, bv: 4, sv: 1, flowCoverage: "unavailable" }, 1, 1).barDelta, 0);
});

test("default row size follows the instrument", () => {
  assert.deepEqual(["NIFTYV6", "NQZ6", "MGCZ6", "ESZ6"].map((s) => defaultRowStepPoints(s)), [5, 2, 1, 1]);
  assert.equal(defaultRowStepPoints("RELIANCE", 0.05), 0.2);
});

const ohlc = (rows) => rows.map(([h, l, c], i) => ({ t: T0 + i * TF, o: c, h, l, c }));
const long = { dir: 1, entry: 100, sl: 90, zoneTop: 101, zoneBot: 99 };

test("trade: a touch does not fill a limit, trading through does, and the stop can hit on the fill bar", () => {
  const touch = simulateTrade(long, ohlc([[105, 100, 104], [106, 101, 105], [107, 102, 106]]), 0, 1, 1);
  assert.equal(touch.status, "pending");
  const stopped = simulateTrade(long, ohlc([[105, 89, 95]]), 0, 36, 1);
  assert.deepEqual([stopped.status, stopped.fillIdx, stopped.exitIdx, stopped.rMult, stopped.pts], ["loss", 0, 0, -1, -10]);
});

test("trade: 1R on the fill bar is not credited; 1R later moves the stop to entry", () => {
  const fillBar = simulateTrade(long, ohlc([[111, 95, 105], [106, 89, 95]]), 0, 36, 1);
  assert.equal(fillBar.status, "loss");
  const be = simulateTrade(long, ohlc([[105, 95, 104], [111, 98, 99], [104, 97, 98]]), 0, 36, 1);
  assert.deepEqual([be.status, be.exitPx, be.beMoved], ["breakeven", 100, true]);
});

test("trade: the stop trails closed candles and mirrors for shorts", () => {
  const rows = [[105, 99, 104], [112, 103, 111], [125, 112, 124], [126, 118, 119], [120, 110, 111]];
  const up = simulateTrade(long, ohlc(rows), 0, 36, 1);
  assert.deepEqual([up.status, up.exitPx, up.rMult, up.exitIdx], ["win", 118, 1.8, 4]);
  const down = simulateTrade({ dir: -1, entry: 100, sl: 110, zoneTop: 101, zoneBot: 99 }, ohlc(rows.map(([h, l, c]) => [200 - l, 200 - h, 200 - c])), 0, 36, 1);
  assert.deepEqual([down.status, down.exitPx, down.rMult, down.exitIdx], ["win", 82, 1.8, 4]);
});

test("trade: runaway price expires the order, a close through the stop invalidates a waiting one, zero risk is invalid", () => {
  assert.equal(simulateTrade(long, ohlc([[123, 104, 120]]), 0).status, "expired");
  assert.equal(simulateTrade({ ...long, waitRejection: true }, ohlc([[102, 85, 88]]), 0).status, "invalidated");
  assert.equal(simulateTrade({ ...long, sl: 100 }, ohlc([[102, 85, 88]]), 0).status, "invalid");
  const market = simulateTrade({ ...long, orderType: "market" }, ohlc([[101, 99, 100], [104, 98, 103]]), 1);
  assert.deepEqual([market.status, market.fillIdx, market.rMult, market.tEnd], ["active", 0, 0.3, null]);
});

// 20 quiet bars, a wide high-volume up bar with buyers in its body, then quiet bars above it.
function driveBars(after) {
  const bars = quietBars(20);
  bars.push(bar(20, 100, 111, 99, 110, 400, [[101, 5, 20], [104, 10, 90], [105, 20, 160], [108, 5, 90]], 360));
  return bars.concat(after.map((f, k) => f(21 + k)));
}

test("initiative drive is found on the closed bar only, with its stop below the bar", () => {
  const bars = driveBars([(i) => quiet(i, 110)]);
  const [s, ...rest] = scan(bars, "enableIdc");
  assert.equal(rest.length, 0);
  assert.deepEqual([s.strategy, s.i, s.dir, s.zoneBot, s.zoneTop], ["IDC", 20, 1, 104, 105]);
  assert.ok(s.sl < 99);
  assert.deepEqual(scan(bars.slice(0, 21), "enableIdc"), [], "the forming bar must not trigger");
});

test("the row size setting reaches the scan", () => {
  const [s] = scan(driveBars([(i) => quiet(i, 110)]), "enableIdc", { rowPoints: 5 });
  assert.equal(s.zoneTop - s.zoneBot, 5);
});

// price falls back to the drive's high-volume row and sellers take it out
const unwinding = () => driveBars([
  (i) => quiet(i, 110), (i) => quiet(i, 109),
  (i) => bar(i, 104, 109, 102, 103, 300, [[108, 10, 10], [105, 180, 20], [103, 40, 40]], 70),
  (i) => quiet(i, 102),
]);

test("delta unwinding fires when sellers take out an earlier drive", () => {
  const found = scan(unwinding(), "enableUnwind", { enableIdc: true });
  assert.deepEqual(found.map((s) => [s.strategy, s.i, s.dir]), [["IDC", 20, 1], ["UNWIND", 23, -1]]);
});

test("the standalone Delta Unwinding indicator finds the same setup without listing the drive", () => {
  assert.deepEqual(scan(unwinding(), "enableUnwind").map((s) => [s.strategy, s.i]), [["UNWIND", 23]]);
  const res = INDICATORS.mt_unwind.compute({ bars: unwinding(), inputs: { rowPoints: 1 }, tick: 1, symbol: "TEST" });
  assert.deepEqual(res.shapes.filter((s) => s.kind === "label").map((s) => [s.i, s.text]), [[23, "Delta Unwind ▼"]]);
});

test("failed breakout needs trapped buyers above the swept high and a close back inside", () => {
  const make = (c, wick) => [...quietBars(20), bar(20, 100, 105, 99, c, 300, [[100, 20, 20], [wick, 5, 120]], 200), quiet(21)];
  const [s] = scan(make(100, 104), "enableFbo");
  assert.deepEqual([s.subtype, s.dir, s.entry, s.sl, s.zoneBot, s.zoneTop], ["FBO Short", -1, 100, 106, 101, 105]);
  assert.deepEqual(scan(make(103, 104), "enableFbo"), []);
  assert.deepEqual(scan(make(100, 99), "enableFbo"), []);
});

test("auction imbalance needs three stacked diagonal imbalances", () => {
  const make = (rows) => [...quietBars(20), bar(20, 100, 105, 99, 104, 300, rows, 260), quiet(21, 104)];
  const [s] = scan(make([[100, 5, 5], [101, 5, 40], [102, 5, 40], [103, 5, 40]]), "enableImb");
  assert.deepEqual([s.subtype, s.dir, s.zoneBot, s.zoneTop, s.entry], ["Imb Stack (3x)", 1, 101, 104, 102.5]);
  assert.deepEqual(scan(make([[100, 5, 5], [101, 5, 40], [102, 30, 40], [103, 5, 40]]), "enableImb"), []);
});

test("range breakout zone spans from the first range bar and the readout counts the outcome", () => {
  const bars = quietBars(15);
  bars.push(bar(15, 100, 101, 99, 100, 400, [[100, 150, 250]], 250));
  for (let i = 16; i < 20; i++) bars.push(quiet(i));
  bars.push(bar(20, 100, 103, 100, 102, 300, [[102, 100, 200]], 200)); // closes above the range
  bars.push(bar(21, 102, 103, 97, 98, 100, [[98, 50, 50]]), quiet(22, 98)); // and fails
  const res = INDICATORS.mt_ad_123.compute({ bars, inputs: { rowPoints: 1, showSlLines: true }, tick: 1, symbol: "TEST" });
  const [rect] = res.shapes.filter((s) => s.kind === "rect"), [line] = res.shapes.filter((s) => s.kind === "line");
  assert.deepEqual([rect.t, rect.t2, rect.price, rect.price2], [bars[15].t, bars[21].t, 101, 99]);
  assert.deepEqual([line.t, line.t2, line.price, line.price2], [bars[15].t, bars[21].t, 98, 98]);
  assert.deepEqual(res.table.rows[1], ["Closed Trades", "1 (0W / 1L / 0BE)"]);
  assert.deepEqual(res.table.rows[4], ["Net Points", "-4.0"]);
});
