// Totals that restart each session, week or month are only shown once their opening is loaded.
import test from "node:test";
import assert from "node:assert/strict";
import { INDICATORS } from "../index.js";
import { cvdSeries } from "../orderflow.js";
import { cvdBuckets } from "../parity-flow.js";
import { registerSymbolMeta } from "../../util.js";
import { aggregate, minuteHistory } from "./sessions.mjs";

const M = 60000;
registerSymbolMeta({ root: "NIFTYTESTFUT", symbol: "NIFTYTESTFUT", provider: "Dhan", kind: "FUT", tz: "Asia/Kolkata", tick: 0.05 });
const split = bars => bars.map((b, i) => ({ ...b, bv: i % 3 ? b.v : 0, sv: i % 3 ? 0 : b.v }));
const markets = [
  { symbol: "NQZ6", length: 1380, minutes: split(minuteHistory(["2026-10-19", "2026-10-20", "2026-10-21"], "NQZ6")) },
  { symbol: "NIFTYTESTFUT", length: 385, minutes: split(minuteHistory(["2026-10-19", "2026-10-20", "2026-10-21"], "NIFTYTESTFUT", () => 385)) },
];
const run = (id, bars, symbol, inputs = {}, extra = {}) => INDICATORS[id].compute({ bars, inputs, symbol, tick: 0.25, chartTf: 60, ...extra });
const blank = values => values.every(Number.isNaN);
const row = (r, id) => r.rows.find(x => x.id === id).values;
/** One print per side and bar, so the tape adds up to the bars exactly. */
const tapeOf = bars => bars.flatMap(b => [[b.t + 100, b.c, b.bv, 1, 1, 0], [b.t + 200, b.c, b.sv, -1, 2, 0]].filter(x => x[2] > 0));
const delta = bars => bars.reduce((s, b) => s + b.bv - b.sv, 0);

for (const { symbol, length, minutes } of markets) {
  const today = minutes.slice(-length), cut = minutes.slice(-200), tail = minutes.slice(-length - 5);

  test(`${symbol}: Cloud 10/20 blanks its VWAP mid-session and says so only when it is shown`, () => {
    const vwap = r => r.plots.find(p => p.id === "vwap");
    const r = run("cloud1020", cut, symbol);
    assert.ok(blank(vwap(r).values));
    assert.match(r.status, /VWAP: session open not loaded/);
    assert.ok(Number.isFinite(r.plots.find(p => p.id === "e10").values.at(-1)), "the averages still draw");
    const hidden = run("cloud1020", cut, symbol, { showVwap: false });
    assert.equal(hidden.status, undefined);
    const full = run("cloud1020", tail, symbol), alone = run("vwap", tail, symbol);
    assert.equal(full.status, undefined);
    assert.ok(blank(vwap(full).values.slice(0, 5)));
    assert.deepEqual([...vwap(full).values], [...alone.plots[0].values]);
    assert.deepEqual(vwap(full).breaks, [5]);
    assert.match(run("cloud1020", today, symbol, { vwapAnchor: "Week" }).status, /VWAP: week open not loaded/);
    assert.ok(Number.isFinite(vwap(run("cloud1020", minutes, symbol, { vwapAnchor: "Week" })).values.at(-1)));
  });

  test(`${symbol}: CVD waits for the opening of its session, week or month`, () => {
    for (const style of ["Candles", "Line"]) {
      const r = run("cvd", cut, symbol, { style }), p = r.plots[0];
      assert.ok([p.values, p.open, p.high, p.low, p.close].filter(Boolean).every(blank));
      assert.match(r.status, /Session open not loaded/);
    }
    const r = run("cvd", tail, symbol), p = r.plots[0];
    assert.equal(r.status, undefined);
    assert.ok(blank(p.close.slice(0, 5)) && blank(p.open.slice(0, 5)));
    assert.deepEqual(run("cvd", tail, symbol, { style: "Line" }).plots[0].breaks, [5]);
    assert.equal(p.open[5], 0);
    assert.equal(p.close.at(-1), delta(today));
    assert.equal(run("cvd", today, symbol).plots[0].close.at(-1), delta(today), "the opening bar itself is enough");
    assert.ok(blank(run("cvd", today, symbol, { anchor: "Week" }).plots[0].close));
    assert.equal(run("cvd", minutes, symbol, { anchor: "Week" }).plots[0].close.at(-1), delta(minutes));
    const month = run("cvd", minutes, symbol, { anchor: "Month" });
    assert.ok(blank(month.plots[0].close));
    assert.match(month.status, /Month open not loaded/);
    const all = run("cvd", cut, symbol, { anchor: "Continuous" });
    assert.equal(all.plots[0].close.at(-1), delta(cut), "Continuous counts what is loaded");
    assert.equal(all.status, undefined);
    assert.deepEqual(run("cvd", minutes, symbol, { anchor: "Continuous", style: "Line" }).plots[0].breaks, []);
  });

  test(`${symbol}: Bar Statistics leaves CVD and VWAP distance empty and names them`, () => {
    const r = run("barstats", cut, symbol, { show_vwap_dist: true });
    assert.ok(blank(row(r, "cvd")) && blank(row(r, "vwap_dist")));
    assert.ok(row(r, "delta").every(Number.isFinite), "per-bar rows are unaffected");
    assert.match(r.status, /Session open not loaded: CVD, VWAP distance/);
    assert.equal(run("barstats", cut, symbol, { show_cvd: false }).status, undefined);
    const whole = run("barstats", tail, symbol, { show_vwap_dist: true });
    assert.equal(row(whole, "cvd").at(-1), delta(today));
    assert.equal(whole.status, undefined);
    assert.equal(row(run("barstats", cut, symbol, { cvd_anchor: "Continuous" }), "cvd").at(-1), delta(cut));
  });

  test(`${symbol}: Session Buy / Sell Volume waits for the session open`, () => {
    const r = run("sessiondelta", cut, symbol);
    assert.ok(r.plots.every(p => blank(p.values)));
    assert.match(r.status, /Session open not loaded/);
    const whole = run("sessiondelta", tail, symbol);
    assert.ok(whole.plots.every(p => blank(p.values.slice(0, 5))));
    assert.equal(whole.plots[0].values.at(-1), today.reduce((s, b) => s + b.bv, 0));
    assert.equal(whole.plots[1].values.at(-1), today.reduce((s, b) => s + b.sv, 0));
    assert.equal(whole.status, undefined);
  });

  test(`${symbol}: CVD by Size needs both the bars and the tape to reach the open`, () => {
    const tape = tapeOf(tail), total = r => r.plots.reduce((s, p) => s + p.values.at(-1), 0);
    const ok = run("cvdsize", tail, symbol, {}, { trades: tape });
    assert.equal(total(ok), delta(today));
    assert.ok(ok.plots.every(p => blank(p.values.slice(0, 5))));
    assert.match(ok.status, /session reset/);
    assert.equal(total(run("cvdsize", today, symbol, {}, { trades: tapeOf(today) })), delta(today), "a tape that starts with the opening bar's own prints");

    const lateBars = run("cvdsize", cut, symbol, {}, { trades: tape });
    assert.ok(lateBars.plots.every(p => blank(p.values)));
    assert.match(lateBars.status, /Session open not loaded/);
    const lateTape = run("cvdsize", tail, symbol, {}, { trades: tapeOf(today.slice(30)) });
    assert.ok(lateTape.plots.every(p => blank(p.values)));
    assert.match(lateTape.status, /Trade tape starts after the session open/);
    const oneMissing = run("cvdsize", today, symbol, {}, { trades: tapeOf(today).slice(1) });
    assert.ok(oneMissing.plots.every(p => blank(p.values)), "even one missing opening print is noticed");
    const continuous = run("cvdsize", tail, symbol, { anchor: "Continuous" }, { trades: tapeOf(today.slice(30)) });
    assert.equal(total(continuous), delta(today.slice(30)));
  });

  test(`${symbol}: bars without recorded flow stay empty and do not hide the rest of the session`, () => {
    const bars = today.map((b, i) => i < 10 ? { ...b, bv: 0, sv: 0, flowCoverage: "unavailable" } : b);
    const known = delta(today.slice(10));
    const c = run("cvd", bars, symbol).plots[0].close;
    assert.ok(blank(c.slice(0, 10)));
    assert.equal(c.at(-1), known);
    const s = run("sessiondelta", bars, symbol);
    assert.equal(s.plots[0].values.at(-1) - s.plots[1].values.at(-1), known);
    const sized = run("cvdsize", bars, symbol, {}, { trades: tapeOf(today.slice(10)) });
    assert.equal(sized.plots.reduce((x, p) => x + p.values.at(-1), 0), known);
  });
}

test("UTC-day CVD in Bar Statistics starts at the first tradable minute of that day", () => {
  const [{ minutes: cme }, { minutes: nse }] = markets;
  const cvd = (bars, symbol) => row(run("barstats", bars, symbol, { cvd_anchor: "UTC day" }), "cvd");
  const midnight = Date.UTC(2026, 9, 21), day = cme.filter(b => b.t >= midnight && b.t < midnight + 86400000);
  assert.equal(cvd(day, "NQZ6").at(-1), delta(day));
  assert.ok(blank(cvd(day.slice(1), "NQZ6")));
  assert.equal(cvd(nse.slice(-385), "NIFTYTESTFUT").at(-1), delta(nse.slice(-385)));
  assert.ok(blank(cvd(nse.slice(-300), "NIFTYTESTFUT")));
  const sunday = cme.filter(b => b.t < Date.UTC(2026, 9, 19));
  assert.equal(cvd(sunday, "NQZ6").at(-1), delta(sunday), "CME opens at 18:00 New York on Sunday");
});

test("a 4h CME bar that holds two sessions leaves session totals out", () => {
  const { minutes, symbol } = markets[0], bars = aggregate(minutes, 14400, symbol);
  for (const id of ["cvd", "sessiondelta"]) assert.ok(Number.isNaN(INDICATORS[id].compute({ bars, symbol, tick: 0.25, chartTf: 14400 }).plots[0].values.at(-1)));
});

test("empty data returns empty series without a status", () => {
  for (const id of ["cloud1020", "cvd", "sessiondelta", "barstats"]) {
    const r = run(id, [], "NQZ6");
    assert.ok(r.plots.every(p => p.values.length === 0));
    assert.equal(r.status, undefined);
  }
  assert.match(run("cvdsize", [], "NQZ6", {}, { trades: [] }).status, /No tape/);
  assert.equal(cvdSeries([], "session", "NQZ6").close.length, 0);
  assert.equal(cvdBuckets([], [], [1], "session", "NQZ6").hasTrades, false);
});
