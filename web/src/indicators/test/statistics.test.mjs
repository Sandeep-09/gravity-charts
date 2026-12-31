// Statistics studies against hand-worked numbers, and what they say when something is missing.
import test from "node:test";
import assert from "node:assert/strict";
import { registerSymbolMeta } from "../../util.js";
import { synth } from "./synth.mjs";
import { tradingDayStart } from "../lib/session.js";
import { nan } from "../lib/math.js";
import { resolveInputs } from "../index.js";
import {
  autocorrelation, changePoints, cointegrationCritical, correlation, dickeyFuller, expectedRescaledRange, hourlyVolume, hurst,
  kelly, matchBars, pairFit, rescaledRange, returns, riskOfRuin, rSquared, secondHistory, secondSymbol, sharpeRatio, statisticsIndicators,
} from "../statistics.js";

registerSymbolMeta({ root: "EQ:STATTEST", symbol: "EQ:STATTEST", provider: "Dhan", kind: "EQ", tz: "Asia/Kolkata", tick: 0.05 });
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b}`);
const T0 = Date.UTC(2026, 9, 20, 14, 0), HOUR = 3600000;
const closes = (list, step = 60000) => list.map((c, i) => ({ t: T0 + i * step, o: c, h: c, l: c, c, v: 1 }));
const byId = Object.fromEntries(statisticsIndicators.map(d => [d.id, d]));
const run = (id, ctx, inputs = {}) => byId[id].compute({ tick: 0.25, symbol: "NQZ6", chartTf: 60, ...ctx, inputs: resolveInputs(byId[id], inputs) });

test("correlation: Sxy 3 over sqrt(5 * 5) = .6", () => {
  near(correlation([1, 2, 3, 4], [2, 1, 4, 3], 4)[3], .6);
  assert.ok(Number.isNaN(correlation([1, 2, 3], [5, 5, 5], 3)[2]));
});
test("pair fit: y = 1.3 + .8 x, last residual .3, squared residuals 1.8", () => {
  const f = pairFit([0, 1, 2, 3], [1, 3, 2, 4], 3, 4);
  near(f.beta, .8); near(f.alpha, 1.3); near(f.spread, .3); near(f.z, .3 / Math.sqrt(.9));
});
test("Dickey-Fuller: gamma -1.5 / 1.25 = -1.2, error sum .45, t = -2.828", () => {
  near(dickeyFuller([1, 0, .5, -.5]), -1.2 / Math.sqrt(.225 / 1.25));
  near(cointegrationCritical(100), -3.3979133);
});
test("candles are matched on their opening time", () => {
  const a = closes([1, 2, 3, 4]), b = [{ t: a[1].t, c: 20 }, { t: a[1].t + 1, c: 9 }, { t: a[3].t, c: 40 }];
  assert.deepEqual(matchBars(a, b), { at: [1, 3], a: [2, 4], b: [20, 40] });
});
test("correlation study: values sit on matched bars and the note names the pair", () => {
  const bars = closes([100, 110, 99, 120, 130]), bars2 = bars.slice(0, 4).map(b => ({ ...b, c: b.c * 3 }));
  const r = run("correlation", { bars, compare: { symbol: "GC", bars: bars2 } }, { length: 3 });
  near(r.plots[0].values[3], 1);
  assert.deepEqual([...r.plots[0].values].map(Number.isFinite), [false, false, false, true, false]);
  assert.match(r.status, /GC/);
});
test("cointegration study: a stationary gap passes the test, two random walks do not", () => {
  const { bars } = synth(300), wobble = [0, .001, -.001, .0005, -.0015, .001, 0, -.0005];
  const partner = bars.map((b, i) => ({ t: b.t, c: Math.exp((Math.log(b.c) - wobble[i % 8] / 20) / 2) }));
  const r = run("cointegration", { bars, compare: { symbol: "GC", bars: partner } });
  assert.match(r.status, /beta (2\.0\d|1\.9\d), cointegrated at 5%/);
  const other = synth(300, { seed: 7 }).bars;
  assert.match(run("cointegration", { bars, compare: { symbol: "GC", bars: other } }).status, /not cointegrated/);
});
test("a missing second symbol is explained", () => {
  const bars = closes([1, 2, 3, 4, 5, 6]), reason = (ctx, inputs) => run("correlation", { bars, ...ctx }, inputs);
  const host = e => ({ entryMinutes: { get: () => e } });
  assert.match(reason({}).status, /GC candles are not available/);
  assert.equal(reason(host({ status: "loading", bars: null })).reason.kind, "loading");
  assert.equal(reason(host({ status: "unavailable", bars: null })).reason.kind, "unavailable");
  assert.match(reason({}, { second: "NQ" }).status, /different/);
  assert.match(reason({ symbol: "XYZ" }).status, /Choose a second symbol/);
  assert.match(reason(host({ status: "ready", bars: [{ t: 1, c: 1 }] })).status, /same times/);
  assert.equal(reason(host({ status: "ready", bars })).reason.kind, "history");
});
test("second symbol: defaults, and one cached request without the forming candle", () => {
  assert.deepEqual(["NIFTY", "NIFTYZ6", "NIFTY_SPOT", "EQ:STATTEST", "NQZ6", "GC", "XYZ"].map(s => secondSymbol(s, "Auto")),
    ["NIFTY_SPOT", "NIFTY_SPOT", "NIFTY", "NIFTY", "GC", "NQ", null]);
  const calls = [], sources = { get: (...a) => { calls.push(a); return { status: "ready", value: { bars: [{ t: 1 }, { t: 2 }] } }; } };
  assert.deepEqual(secondHistory(sources, closes([1, 2]), 300).get("GC").bars, [{ t: 1 }]);
  assert.equal(calls[0][1], "/api/bars?symbol=GC&tf=300&limit=500");
});
test("rescaled range: returns 1 2 3 6 give range 3 over sqrt(3.5)", () => {
  near(rescaledRange([0, 1, 3, 6, 12], 4, 4), 3 / Math.sqrt(3.5));
  near(expectedRescaledRange(2), 1);
  near(expectedRescaledRange(3), (2 / Math.PI) * (Math.SQRT2 + Math.SQRT1_2));
  near(expectedRescaledRange(4), (1 / 2) * (Math.sqrt(3) + 1 + Math.sqrt(1 / 3))); // gamma(1.5) / gamma(2) = sqrt(pi) / 2
});
test("Hurst: slope over blocks of 8, 16 and 32, and a sensible reading", () => {
  const { bars } = synth(1500), p = bars.map(b => Math.log(b.c)), h = hurst(p, 64, false);
  const mean = n => { let s = 0; for (let e = 200; e > 136; e -= n) s += rescaledRange(p, e, n); return Math.log(s / (64 / n)); };
  near(h[200], (mean(32) - mean(8)) / Math.log(4)); // with three even steps the middle block has no weight
  const avg = v => { const x = v.filter(Number.isFinite); return x.reduce((s, y) => s + y, 0) / x.length; };
  assert.ok(Math.abs(avg(hurst(p, 256)) - .5) < .1);
  const flips = p.map((_, i) => (i % 2) * .01 + i * 1e-6 * (i % 3)), runs = p.map((_, i) => Math.sin(i / 60));
  assert.ok(avg(hurst(flips, 128)) < .3); assert.ok(avg(hurst(runs, 128)) > .8);
});
test("autocorrelation: 1 2 3 4 5 at lag 1 is 4 / 10", () => {
  near(autocorrelation(Float64Array.of(1, 2, 3, 4, 5), 5, 1)[4], .4);
  assert.equal(run("autocorrelation", { bars: closes([1, 2]) }, { length: 10, lag: 10 }).plots.length, 0);
});
test("change points: a move of 2 deviations adds 1.5 to the sum, then both sums restart", () => {
  const x = Float64Array.of(1, -1, 1, -1, 2 * Math.sqrt(4 / 3)), a = changePoints(x, 4, .5, 1);
  near(a.up[4], 1.5); assert.equal(a.down[4], 0); assert.deepEqual(a.changes, [{ i: 4, up: true }]);
  near(changePoints(x, 4, .5, 9, true).up[4], 3 / Math.SQRT2 - .5);
  assert.deepEqual(changePoints(x.map(v => -v), 4, .5, 1).changes, [{ i: 4, up: false }]);
  const later = changePoints(Float64Array.of(...x, 0), 4, .5, 1);
  assert.ok(later.up[5] < .5, "the sum restarted after the mark");
});
test("R-squared: closes 1 3 2 4 slope .8, 16 / 25", () => {
  const { r2, slope } = rSquared(closes([1, 3, 2, 4]), 4);
  near(r2[3], .64); near(slope[3], .8);
  assert.ok(Number.isNaN(rSquared(closes([5, 5, 5]), 3).r2[2]));
});
test("Sharpe: mean .02, sample deviation .0141421, four periods a year", () => {
  near(sharpeRatio(.02, Math.sqrt(.0002), 4), 2 * Math.SQRT2);
  near(sharpeRatio(.02, Math.sqrt(.0002), 4, .04), Math.SQRT2);
});
test("Kelly: 60% wins of 2 against losses of 1 is 40%; 40% at even money is -20%", () => {
  near(kelly(.6, 2, 1), .4); near(kelly(.4, 1, 1), -.2);
});
test("risk of ruin: (q / p)^units at even money, and the root of .4x^3 - x + .6", () => {
  near(riskOfRuin(.6, 1, 10), (2 / 3) ** 10);
  near(riskOfRuin(.4, 2, 1), (-.4 + Math.sqrt(1.12)) / .8);
  assert.equal(riskOfRuin(.5, 1, 10), 1); assert.equal(riskOfRuin(.3, 2, 5), 1); assert.equal(riskOfRuin(1, 1, 5), 0);
});
test("Sharpe, Kelly and ruin say which record they use", () => {
  const bars = closes(Array.from({ length: 40 }, (_, i) => 100 + (i % 3) + i / 10));
  for (const id of ["sharpe", "kelly", "riskofruin"]) {
    const own = run(id, { bars }, { length: 20 });
    assert.match(own.status, /returns of 20 bars, as if long/); assert.match(own.plots[0].title, /bar returns/);
    const blank = run(id, { bars }, { basis: "Entered trade record" });
    assert.equal(blank.plots.length, 0); assert.match(blank.status, /Enter your trade record/);
    const typed = run(id, { bars }, { basis: "Entered trade record", winRate: 60, averageWin: 2, averageLoss: 1, averageReturn: 2, deviation: 4, tradesPerYear: 100 });
    assert.match(typed.status, /entered trade record/); assert.match(typed.plots[0].title, /your trades/);
    near(typed.plots[0].values[39], { sharpe: 5, kelly: 40, riskofruin: 100 * riskOfRuin(.6, 2, 20) }[id]);
  }
});
test("Kelly from bars: two up bars of 10%, one down bar of 10%, one unchanged", () => {
  const list = [100, 110, 121, 108.9, 108.9], bars = closes([...list, ...Array(7).fill(108.9)]);
  near(run("kelly", { bars }, { length: 10 }).plots[0].values[10], 100 * (2 / 3 - 1 / 3));
});
test("returns across a session break can be left out without losing the window", () => {
  const open = tradingDayStart(20745, "NQZ6"), bars = closes([100, 101, 103, 102, 90, 91, 92, 90, 93, 95, 94, 97, 99]).map((b, i) => ({ ...b, t: open + (i - 4) * 60000 }));
  const values = run("sharpe", { bars }, { length: 10, sessionGaps: false }).plots[0].values;
  assert.ok(Number.isNaN(values[10])); assert.ok(Number.isFinite(values[11])); // 11 returns up to bar 11, one of them skipped
  const kept = [...returns(bars.slice(0, 12))].filter((_, i) => i && i !== 4), m = kept.reduce((s, v) => s + v, 0) / 10;
  near(values[11], m / Math.sqrt(kept.reduce((s, v) => s + (v - m) ** 2, 0) / 9) * Math.sqrt(252 * 1380), 1e-6);
});
test("volume by hour: running total, and the mean of the same hour in earlier sessions", () => {
  // Two half-hour bars in each of the first two hours, for three NSE sessions.
  const day = k => tradingDayStart(20745 + k, "EQ:STATTEST"), v = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 9, 9, 9]];
  const bars = v.flatMap((row, k) => row.map((x, j) => ({ t: day(k) + j * HOUR / 2, o: 1, h: 1, l: 1, c: 1, v: x })));
  const h = hourlyVolume(bars, "EQ:STATTEST", 20);
  assert.deepEqual([...h.soFar], [1, 3, 3, 7, 5, 11, 7, 15, 9, 18, 9, 18]);
  assert.deepEqual([...h.average.slice(4)], [3, 3, 7, 7, 7, 7, 11, 11]);
  assert.equal(hourlyVolume(bars, "EQ:STATTEST", 1).average[8], 11);
  assert.ok(Number.isNaN(hourlyVolume(bars.slice(1), "EQ:STATTEST", 20).average[4]), "a part hour is not averaged");
  const r = run("volumebyhour", { bars, symbol: "EQ:STATTEST" });
  // finished hours only: 10:15 is (7 + 15) / 2 = 11, 09:15 is (3 + 11 + 18) / 3 = 10.67
  assert.deepEqual(r.table.rows, [["Hour (IST)", "Average"], ["10:15", "11 (51%)"], ["09:15", "11 (49%)"]]);
  assert.match(run("volumebyhour", { bars: bars.map(b => ({ ...b, v: 0 })) }).status, /no volume/);
});
test("earlier values do not change when bars are added", () => {
  const { bars } = synth(800), partner = synth(800, { seed: 5 }).bars;
  for (const def of statisticsIndicators) {
    const at = b => run(def.id, { bars: b, compare: { symbol: "GC", bars: partner } }), full = at(bars), part = at(bars.slice(0, 700));
    part.plots.forEach((p, k) => { for (let i = 0; i < 700; i++) assert.ok(Object.is(p.values[i], full.plots[k].values[i]), `${def.id} ${p.id} ${i}`); });
    assert.deepEqual(part.shapes, full.shapes.filter(s => s.i < 700));
  }
  assert.ok(nan(1).every(Number.isNaN));
});

test("Sharpe uses the session length at the end of each return window", () => {
  const bars = closes([100, 102, 101, 103, 102, 104, 103, 105, 104, 106, 105, 107, 108])
    .map((b, i) => ({ ...b, t: Date.UTC(2026, 11, i < 11 ? 4 : 7, 5, i) }));
  const series = b => run("sharpe", { bars: b, symbol: "NIFTY" }, { length: 10, sessionGaps: false }).plots[0].values;
  const values = series(bars);
  assert.ok(values[10] > 0);
  assert.equal(values[10], series(bars.slice(0, 11))[10]);
  assert.ok(Number.isNaN(values[11]));
  assert.ok(Number.isFinite(values[12]));
  const spot = run("sharpe", { bars, symbol: "NIFTY_SPOT" }, { length: 10, sessionGaps: false });
  near(values[12] / spot.plots[0].values[12], Math.sqrt(390 / 375));
});
