// Volatility estimators against hand-worked numbers. Prices are powers of e where that keeps the logs simple.
import test from "node:test";
import assert from "node:assert/strict";
import { registerSymbolMeta } from "../../util.js";
import { synth } from "./synth.mjs";
import { tradingDayStart } from "../lib/session.js";
import {
  barsPerYear, choppiness, dailyRanges, ewmaVariance, garmanKlass, parkinson, rogersSatchell,
  sessionMinutes, sessionOpens, volatilityRangeIndicators, yangZhang,
} from "../volatility-range.js";
import { resolveInputs } from "../index.js";

registerSymbolMeta({ root: "EQ:VOLTEST", symbol: "EQ:VOLTEST", provider: "Dhan", kind: "EQ", tz: "Asia/Kolkata", tick: 0.05 });
const near = (a, b, eps = 1e-12) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b}`);
const HOUR = 3600000, T0 = Date.UTC(2026, 9, 20, 14, 0);
/** Bar from log prices relative to 100. */
const lb = (i, o, h, l, c) => ({ t: T0 + i * 60000, o: 100 * Math.exp(o), h: 100 * Math.exp(h), l: 100 * Math.exp(l), c: 100 * Math.exp(c), v: 1 });
// Bar A: u .02 d -.01 c .01 (range .03). Bar B opens .02 above A's close: u .01 d -.03 c -.02 (range .04).
const A = lb(0, 0, .02, -.01, .01), B = lb(1, .03, .04, 0, .01), C = lb(2, .01, .03, 0, .02);
const byId = Object.fromEntries(volatilityRangeIndicators.map(d => [d.id, d]));
const run = (id, ctx, inputs = {}) => byId[id].compute({ tick: 0.25, ...ctx, inputs: resolveInputs(byId[id], inputs) });

test("Parkinson: (.03^2 + .04^2) / 2 / (4 ln 2)", () => {
  const v = parkinson([A, B], 2);
  assert.ok(Number.isNaN(v[0]));
  near(v[1], .00125 / 2.772588722239781);
});
test("Garman-Klass: bar A .00045 - .38629436 * .0001, bar B .0008 - .38629436 * .0004", () => {
  near(garmanKlass([A, B], 2)[1], (.00045 - .0000386294361 + .0008 - .000154517744) / 2, 1e-12);
});
test("Rogers-Satchell: bar A .02*.01 + -.01*-.02 = .0004, bar B .01*.03 + -.03*-.01 = .0006", () => {
  near(rogersSatchell([A, B], 2)[1], .0005);
  near(rogersSatchell([lb(0, 0, .05, 0, .05)], 1)[0], 0); // a straight run has no volatility left after its trend
});
test("Yang-Zhang: gaps .02 and 0, closes -.02 and .01, k = .34 / (1.34 + 3)", () => {
  // var(gap) = .0002, var(close) = .00045; RS of C = .02*.01 + -.01*-.02 = .0004, so the mean with B is .0005
  const k = .34 / 4.34, v = yangZhang([A, B, C], 2);
  assert.ok(Number.isNaN(v[1]));
  near(v[2], .0002 + k * .00045 + (1 - k) * .0005);
  near(yangZhang([A, B, C], 2, [0, 1, 0])[2], k * .00045 + (1 - k) * .0005);
});
test("EWMA: seeded with the mean of two squared returns, then .9 old + .1 new", () => {
  const bars = [0, .01, .03, .02, .02].map((c, i) => lb(i, c, c, c, c)); // returns .01 .02 -.01 0
  const v = ewmaVariance(bars, .9, 2);
  assert.ok(Number.isNaN(v[1]));
  near(v[2], .00025); near(v[3], .000235); near(v[4], .0002115);
  near(ewmaVariance(bars, .9, 2, [0, 0, 0, 1, 0])[4], .000225); // bar 3 skipped: .9 * .00025
});
test("Choppiness: true ranges 2, 2, 2 over a range of 4, and a straight run", () => {
  const bar = (i, l, h, c) => ({ t: i * 60000, o: l, h, l, c });
  const bars = [bar(0, 10, 12, 11), bar(1, 11, 13, 12), bar(2, 12, 14, 13)];
  near(choppiness(bars, 3)[2], 100 * Math.log10(1.5) / Math.log10(3)); // 36.907
  near(choppiness(bars, 3)[2], 36.90702464285426, 1e-9);
  assert.ok(Number.isNaN(choppiness([0, 1, 2].map(i => bar(i, 5, 5, 5)), 3)[2]));
});
test("a year uses each market's own session", () => {
  const cme = Date.UTC(2026, 9, 20, 14), nse = Date.UTC(2026, 11, 8, 5);
  assert.equal(sessionMinutes("NQZ6", cme), 1380);
  assert.equal(sessionMinutes("EQ:VOLTEST", nse), 375);
  assert.equal(sessionMinutes("NIFTY", nse), 390); // futures close at 15:45 from 7 December 2026
  assert.equal(sessionMinutes("NIFTYZ6", nse), 390); assert.equal(sessionMinutes("NIFTY_SPOT", nse), 375);
  assert.equal(sessionMinutes("NIFTY", Date.UTC(2026, 5, 1, 5)), 375);
  assert.equal(barsPerYear([{ t: cme }], 300, "NQZ6", 252), 252 * 276);
  assert.equal(barsPerYear([{ t: nse }], 300, "EQ:VOLTEST", 250), 250 * 75);
  assert.equal(barsPerYear([{ t: nse }], 86400, "EQ:VOLTEST", 250), 250);
});
test("the study annualises: Parkinson on five-minute NSE bars", () => {
  const bars = [A, B].map((b, i) => ({ ...b, t: Date.UTC(2026, 9, 20, 5) + i * 300000 }));
  const r = run("vol_parkinson", { bars, symbol: "EQ:VOLTEST", chartTf: 300 }, { length: 2 });
  near(r.plots[0].values[1], 100 * Math.sqrt(.00125 / 2.772588722239781 * 252 * 75), 1e-9);
});
test("the first bar of a session is found, and only then", () => {
  const open = tradingDayStart(20745, "NQZ6");
  assert.deepEqual([...sessionOpens([open - 2 * HOUR, open, open + HOUR].map(t => ({ t })), "NQZ6")], [0, 1, 0]);
});

/** Hourly sessions: day k ranges from 100 to 100 + ranges[k], reached on its second bar. */
function sessions(ranges, symbol = "NQZ6") {
  return ranges.flatMap((range, k) => [0, 1, 2].map(j => ({ t: tradingDayStart(20745 + k, symbol) + j * HOUR, o: 100, h: j ? 100 + range : 101, l: 100, c: 100, v: 1 })));
}
test("ADR: ranges 10 and 20 average 15, projected from the running high and low", () => {
  const bars = sessions([10, 20, 12]), a = dailyRanges(bars, 2, "NQZ6", 3600);
  assert.deepEqual([...a.upper].map(v => (Number.isNaN(v) ? null : v)), [null, null, null, null, null, null, 115, 115, 115]);
  assert.deepEqual([...a.lower.slice(6)], [86, 97, 97]);
  assert.deepEqual(a.last, { adr: 15, range: 12 }); assert.deepEqual(a.breaks, [3, 6]);
  const r = run("adr", { bars, symbol: "NQZ6", chartTf: 3600 }, { sessions: 2 });
  assert.deepEqual(r.table.rows, [["ADR (2)", "15.00"], ["This session", "12.00"], ["Used", "80%"]]);
});
test("ADR: hourly history fills in sessions the chart lacks; otherwise it says how many it has", () => {
  const all = sessions([10, 20, 12]), bars = all.slice(6);
  assert.equal(dailyRanges(bars, 2, "NQZ6", 3600, all).last.adr, 15);
  const short = run("adr", { bars, symbol: "NQZ6", chartTf: 3600 }, { sessions: 2 });
  assert.equal(short.reason.kind, "history"); assert.match(short.reason.detail, /2 complete sessions and 0 are/);
  assert.equal(run("adr", { bars, symbol: "NQZ6", chartTf: 3600, entryMinutes: { loading: true, hours: null } }).reason.kind, "loading");
  // a session joined part-way has an unknown high and low
  assert.ok(dailyRanges(all.slice(7), 1, "NQZ6", 3600, all).upper.every(Number.isNaN));
});
test("closed values do not change when bars are added", () => {
  const { bars } = synth(600);
  for (const def of volatilityRangeIndicators) {
    const ctx = { symbol: "NQZ6", chartTf: 60 }, inputs = def.id === "adr" ? { sessions: 1 } : {};
    const full = run(def.id, { ...ctx, bars }, inputs), part = run(def.id, { ...ctx, bars: bars.slice(0, 500) }, inputs);
    part.plots.forEach((p, k) => { for (let i = 0; i < 500; i++) assert.ok(Object.is(p.values[i], full.plots[k].values[i]), `${def.id} ${i}`); });
  }
});

test("a longer futures session does not rescale earlier volatility", () => {
  const bars = Array.from({ length: 22 }, (_, i) => ({
    ...[A, B, C][i % 3], t: Date.UTC(2026, 11, i < 21 ? 4 : 7, 5, i),
  }));
  for (const { id } of volatilityRangeIndicators.filter(d => d.id.startsWith("vol_"))) {
    const at = b => run(id, { bars: b, symbol: "NIFTY", chartTf: 60 }).plots[0].values[20];
    assert.ok(at(bars) > 0);
    assert.equal(at(bars), at(bars.slice(0, 21)), id);
    const final = symbol => run(id, { bars, symbol, chartTf: 60 }).plots[0].values[21];
    near(final("NIFTY") / final("NIFTY_SPOT"), Math.sqrt(390 / 375));
  }
});
