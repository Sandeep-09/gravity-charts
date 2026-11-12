// Hand-checked values for the shared helpers.
import test from "node:test";
import assert from "node:assert/strict";
import {
  ema, highest, highestBars, lowest, lowestBars, rma, shiftBack, sma, stdev, sum, trueRange, vwma, wma,
} from "../lib/math.js";
import { alpha, parseColor } from "../lib/color.js";
import { fmtSi, fmtSize, tickDecimals } from "../lib/format.js";
import { nyOffset, periodEnd, periodId, tradingDay, tradingDayStart } from "../lib/session.js";
import { mergeBigTrades } from "../trades.js";
import { INDICATORS, resolveInputs } from "../index.js";

const F = (a) => Float64Array.from(a);
function close(actual, expected, eps = 1e-9) {
  assert.equal(actual.length, expected.length, "length");
  for (let i = 0; i < expected.length; i++) {
    const a = actual[i], e = expected[i];
    if (Number.isNaN(e)) assert.ok(Number.isNaN(a), `[${i}] expected NaN, got ${a}`);
    else assert.ok(Math.abs(a - e) <= eps, `[${i}] expected ${e}, got ${a}`);
  }
}
const N = NaN;

test("sma: full windows only, NaN inside a window poisons it", () => {
  close(sma(F([1, 2, 3, 4, 5]), 3), [N, N, 2, 3, 4]);
  close(sma(F([1, N, 3, 4, 5, 6]), 2), [N, N, N, 3.5, 4.5, 5.5]);
});

test("ema / rma: SMA seed, then recursive", () => {
  close(ema(F([2, 4, 6, 8, 12]), 3), [N, N, 4, 6, 9]);
  close(rma(F([2, 4, 6, 8, 12]), 3), [N, N, 4, 16 / 3, 68 / 9]);
  // leading NaN: seeding starts at the first valid value
  close(ema(F([N, 2, 4, 6, 8]), 3), [N, N, N, 4, 6]);
});

test("wma, vwma, stdev, sum", () => {
  close(wma(F([1, 2, 3, 4]), 3), [N, N, 14 / 6, 20 / 6]);
  close(vwma(F([10, 20]), F([1, 3]), 2), [N, 17.5]);
  close(vwma(F([10, 20]), F([0, 0]), 2), [N, N]);
  assert.equal(stdev(F([2, 4, 4, 4, 5, 5, 7, 9]), 8)[7], 2);
  close(sum(F([1, 2, 3, 4]), 2), [N, 3, 5, 7]);
  close(shiftBack(F([1, 2, 3]), 1), [N, 1, 2]);
});

test("highest / lowest / *Bars (a tie keeps the newest bar)", () => {
  close(highest(F([1, 3, 2, 5, 4]), 3), [N, N, 3, 5, 5]);
  close(lowest(F([1, 3, 2, 5, 4]), 3), [N, N, 1, 2, 2]);
  close(highestBars(F([1, 3, 3, 2]), 3), [N, N, 0, -1]);
  close(lowestBars(F([5, 1, 1, 2, 3]), 3), [N, N, 0, -1, -2]);
  close(highest(F([1, N, 2, 3, 4]), 2), [N, N, N, 3, 4]);
});

test("trueRange: bar 0 is high - low, then max of the three gaps", () => {
  const bars = [{ h: 10, l: 8, c: 9 }, { h: 12, l: 9.5, c: 11 }, { h: 11, l: 7, c: 8 }];
  close(trueRange(bars), [2, 3, 4]);
});

test("colours", () => {
  assert.deepEqual(parseColor("#6C9BD2"), [108, 155, 210, 1]);
  assert.equal(alpha("#787B86", 70), "rgba(120, 123, 134, 0.7)");
  assert.equal(alpha("rgba(10, 20, 30, 0.5)", 50), "rgba(10, 20, 30, 0.25)");
  assert.equal(alpha("not-a-colour", 50), "not-a-colour");
});

test("formatting", () => {
  assert.equal(tickDecimals(0.25), 2);
  assert.equal(tickDecimals(0.1), 1);
  assert.equal(tickDecimals(1), 0);
  assert.equal(fmtSi(1234), "1.23K");
  assert.equal(fmtSize(57.34), "57.3");
  assert.equal(fmtSize(1234), "1.2K");
  assert.equal(fmtSize(432.4), "432");
});

test("session calendar: 18:00 ET rollover in summer and winter, DST edges", () => {
  const H = 3600000;
  // 2026-07-15 17:59 EDT = 21:59 UTC belongs to the 15th; 18:00 EDT starts the 16th
  assert.equal(tradingDay(Date.UTC(2026, 6, 15, 21, 59)), Date.UTC(2026, 6, 15) / 86400000);
  assert.equal(tradingDay(Date.UTC(2026, 6, 15, 22, 0)), Date.UTC(2026, 6, 16) / 86400000);
  // winter: 18:00 EST = 23:00 UTC
  assert.equal(tradingDay(Date.UTC(2026, 0, 15, 22, 59)), Date.UTC(2026, 0, 15) / 86400000);
  assert.equal(tradingDay(Date.UTC(2026, 0, 15, 23, 0)), Date.UTC(2026, 0, 16) / 86400000);
  assert.equal(tradingDayStart(Date.UTC(2026, 6, 16) / 86400000), Date.UTC(2026, 6, 15, 22));
  assert.equal(tradingDayStart(Date.UTC(2026, 0, 16) / 86400000), Date.UTC(2026, 0, 15, 23));
  // 2026 DST: 8 March 07:00 UTC to 1 November 06:00 UTC
  assert.equal(nyOffset(Date.UTC(2026, 2, 8, 6, 59)), -5 * H);
  assert.equal(nyOffset(Date.UTC(2026, 2, 8, 7, 0)), -4 * H);
  assert.equal(nyOffset(Date.UTC(2026, 10, 1, 5, 59)), -4 * H);
  assert.equal(nyOffset(Date.UTC(2026, 10, 1, 6, 0)), -5 * H);
  // Sunday 18:00 ET opens Monday's trading day and the new week
  const sunOpen = Date.UTC(2026, 9, 18, 22, 0);
  const fri = Date.UTC(2026, 9, 23, 19, 0);
  const prevFri = Date.UTC(2026, 9, 16, 19, 0);
  assert.equal(periodId(sunOpen, "week"), periodId(fri, "week"));
  assert.notEqual(periodId(prevFri, "week"), periodId(sunOpen, "week"));
  assert.equal(periodEnd(fri, "week"), Date.UTC(2026, 9, 25, 22, 0));
  assert.equal(periodEnd(fri, "session"), Date.UTC(2026, 9, 23, 22, 0));
  // October ends where trading date 1 November begins: Saturday 31 October 18:00 EDT = 22:00 UTC
  assert.equal(periodEnd(Date.UTC(2026, 9, 30, 15, 0), "month"), Date.UTC(2026, 9, 31, 22, 0));
  // the first November session (Sunday 1 November, 18:00 EST = 23:00 UTC) is in November
  assert.notEqual(periodId(Date.UTC(2026, 10, 1, 23, 0), "month"), periodId(Date.UTC(2026, 9, 30, 15, 0), "month"));
});

test("resolveInputs: defaults, coercion and clamping", () => {
  const r = resolveInputs(INDICATORS.rsi, { period: "21", overbought: undefined, smoothingType: "Bogus", colorExtremes: "false" });
  assert.equal(r.period, 21);
  assert.equal(r.overbought, 70);
  assert.equal(r.smoothingType, "None");
  assert.equal(r.colorExtremes, false);
  assert.equal(resolveInputs(INDICATORS.wma, { period: -5 }).period, 1);
  assert.equal(resolveInputs(INDICATORS.pivots, { pivotsBack: 99 }).pivotsBack, 40);
});

test("mergeBigTrades: aggressor id, then side+price within 100 ms of the group's first, then min size", () => {
  const trades = [
    [1000, 100, 2, 1, 5, 0], [1000, 100, 3, 1, 5, 0], // one order (id 5): 5 lots
    [1060, 100, 4, 1, 6, 0], // new order, same side and price, 60 ms after the group start: joins (9)
    [1120, 100, 4, 1, 8, 0], // 120 ms after the group start: a new group
    [1130, 100, 1, -1, 0, 0], // no aggressor id, other side: its own group, below min size
    [2000, 100, 1, 1, 9, 0], [2001, 101, 3, 1, 9, 0], // one order across two prices: VWAP 100.75
  ];
  const out = mergeBigTrades(trades, { minSize: 2, byOrder: true, periodMs: 100 });
  assert.deepEqual(out, [
    { t: 1060, price: 100, size: 9, side: 1, fills: 3, aggId: 6 },
    { t: 1120, price: 100, size: 4, side: 1, fills: 1, aggId: 8 },
    { t: 2001, price: 100.75, size: 4, side: 1, fills: 2, aggId: 9 },
  ]);
  // by order only
  const byOrder = mergeBigTrades(trades, { minSize: 2, byOrder: true, periodMs: 0 });
  assert.deepEqual(byOrder.map((x) => x.size), [5, 4, 4, 4]);
  // no merging at all
  const raw = mergeBigTrades(trades, { minSize: 3, byOrder: false, periodMs: 0 });
  assert.deepEqual(raw.map((x) => x.size), [3, 4, 4, 3]);
  // a zero aggressor id never merges by order, but can merge by period
  const zero = mergeBigTrades([[0, 50, 1, -1, 0, 0], [10, 50, 1, -1, 0, 0]], { minSize: 2 });
  assert.deepEqual(zero.map((x) => [x.size, x.fills]), [[2, 2]]);
});
