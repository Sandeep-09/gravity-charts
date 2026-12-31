// Session-anchored values must be exact or absent, whatever the chart interval and loaded history.
import test from "node:test";
import assert from "node:assert/strict";
import { INDICATORS } from "../index.js";
import { registerSymbolMeta } from "../../util.js";
import { aggregate, fakeSources, highLow, minuteHistory } from "./sessions.mjs";

registerSymbolMeta({ root: "NIFTYTESTFUT", symbol: "NIFTYTESTFUT", provider: "Dhan", kind: "FUT", tz: "Asia/Kolkata", tick: 0.05 });
registerSymbolMeta({ root: "GC", symbol: "GCZ6", tick: 0.1, session: { rthOpen: "08:20", rthClose: "13:30" } });

const M = 60000, H = 60 * M;
const week = ["2026-10-19", "2026-10-20", "2026-10-21", "2026-10-22"]; // Mon to Thu, New York on daylight time
const winter = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"];
const ny = (date, clock, offset = "-04:00") => Date.parse(`${date}T${clock}:00${offset}`);

function run(id, { minutes, bars, tf, symbol = "NQZ6", inputs = {}, history = true, status, now = minutes.at(-1).t + M }) {
  const def = INDICATORS[id], sources = fakeSources(minutes, now, { status });
  const entryMinutes = history ? def.entryMinutes?.(sources, bars, tf, symbol, 0, bars.length - 1) : undefined;
  return { ...def.compute({ bars, inputs, tick: 0.25, symbol, chartTf: tf, entryMinutes }), urls: sources.urls };
}
const at = (r, id) => r.plots.find(p => p.id === id).values.at(-1);
/** A regular-session study is blank after the close: take its final value. */
const final = (r, id) => r.plots.find(p => p.id === id).values.findLast(Number.isFinite);
const level = (r, name) => {
  const label = r.shapes.find(s => s.kind === "label" && s.text.startsWith(name + " "));
  return label ? +label.text.slice(name.length + 1) : null;
};
const only = (...on) => Object.fromEntries(INDICATORS.keylevels.inputs.filter(i => i.name.startsWith("show") && !["showLabels", "showValues"].includes(i.name)).map(i => [i.name, on.includes(i.name)]));

for (const [season, dates, offset] of [["summer", week, "-04:00"], ["winter", winter, "-05:00"]]) {
  const minutes = minuteHistory(dates, "NQZ6"), day = dates.at(-1);
  const open = ny(day, "09:30", offset);
  const [ibh, ibl] = highLow(minutes, open, open + H);
  const night = highLow(minutes, ny(dates.at(-2), "18:00", offset), open);
  const priorDay = highLow(minutes, ny(dates.at(-3), "18:00", offset), ny(dates.at(-2), "17:00", offset));

  for (const tf of [300, 900, 1800, 3600, 7200, 14400]) {
    test(`Key Levels on ${tf / 60}m CME bars match 1-minute history (${season})`, () => {
      const bars = aggregate(minutes, tf, "NQZ6");
      const get = (flag, name) => level(run("keylevels", { minutes, bars, tf, inputs: only(flag) }), name);
      assert.equal(get("showRTHOpen", "RTH open"), minutes.find(m => m.t === open).o);
      assert.equal(get("showIB", "IB high"), ibh);
      assert.equal(level(run("keylevels", { minutes, bars, tf, inputs: only("showONH") }), "ONH"), night[0]);
      assert.equal(get("showONL", "ONL"), night[1]);
      assert.equal(get("showPDH", "PDH"), priorDay[0]);
      assert.equal(get("showPDL", "PDL"), priorDay[1]);
    });
    test(`Initial Balance and Previous Session on ${tf / 60}m CME bars (${season})`, () => {
      const bars = aggregate(minutes, tf, "NQZ6");
      const ib = run("initialbalance", { minutes, bars, tf, inputs: { rthOnly: true } });
      assert.deepEqual([final(ib, "high"), final(ib, "low")], [ibh, ibl]);
      const eth = run("initialbalance", { minutes, bars, tf });
      const start = ny(dates.at(-2), "18:00", offset);
      assert.deepEqual([at(eth, "high"), at(eth, "low")], highLow(minutes, start, start + H));
      const prev = run("previoussession", { minutes, bars, tf });
      assert.deepEqual([at(prev, "h"), at(prev, "l")], priorDay);
    });
  }

  test(`without finer history a misaligned bar leaves the level out and says so (${season})`, () => {
    for (const [tf, status] of [[3600, undefined], [7200, "unavailable"]]) {
      const bars = aggregate(minutes, tf, "NQZ6");
      const r = run("keylevels", { minutes, bars, tf, history: !!status, status, inputs: only("showRTHOpen", "showIB") });
      assert.deepEqual(r.shapes, []);
      assert.match(r.status, /Not available.*regular open, initial balance/);
      const ib = run("initialbalance", { minutes, bars, tf, history: false, inputs: { rthOnly: true } });
      assert.ok(ib.plots.every(p => p.values.every(Number.isNaN)));
      assert.match(ib.status, /not available/);
    }
    const loading = run("keylevels", { minutes, bars: aggregate(minutes, 3600, "NQZ6"), tf: 3600, status: "loading", inputs: only("showIB") });
    assert.match(loading.status, /^Loading: initial balance/);
  });
}

test("GC's 08:20 open is exact on 15m and 1h bars", () => {
  const minutes = minuteHistory(week, "GCZ6"), open = ny("2026-10-22", "08:20");
  for (const tf of [900, 3600]) {
    const r = run("initialbalance", { minutes, bars: aggregate(minutes, tf, "GCZ6"), tf, symbol: "GCZ6", inputs: { rthOnly: true } });
    assert.deepEqual([final(r, "high"), final(r, "low")], highLow(minutes, open, open + H));
  }
});

test("history that starts mid-session: VWAP and session returns wait for a loaded open", () => {
  const minutes = minuteHistory(week, "NQZ6"), full = run("vwap", { minutes, bars: minutes, tf: 60 });
  const cut = minutes.slice(-400), r = run("vwap", { minutes, bars: cut, tf: 60 });
  assert.ok(r.plots.every(p => p.values.every(Number.isNaN)));
  assert.match(r.status, /Session open not loaded/);
  const two = minutes.slice(-1380 - 10), loaded = run("vwap", { minutes, bars: two, tf: 60 });
  assert.ok(loaded.plots[0].values.slice(0, 10).every(Number.isNaN), "the partial session stays blank");
  assert.equal(at(loaded, "vwap"), at(full, "vwap"));
  assert.equal(loaded.status, undefined);
  const exact = run("vwap", { minutes, bars: minutes.slice(-1380), tf: 60 });
  assert.equal(at(exact, "vwap"), at(full, "vwap"), "the opening bar itself is enough");
  const returns = run("sessionreturns", { minutes, bars: cut, tf: 60 });
  assert.ok(returns.plots[0].values.every(Number.isNaN));
  const weekly = run("vwap", { minutes, bars: minutes.slice(-1400), tf: 60, inputs: { anchor: "Week" } });
  assert.ok(weekly.plots[0].values.every(Number.isNaN));
  assert.equal(at(run("vwap", { minutes, bars: minutes, tf: 60, inputs: { anchor: "Week" } }), "vwap") > 0, true);
});

test("history that starts inside the previous session: its range comes from hourly bars or stays blank", () => {
  const minutes = minuteHistory(week, "NQZ6"), bars = minutes.slice(-1380 - 200);
  const truth = highLow(minutes, ny("2026-10-20", "18:00"), ny("2026-10-21", "17:00"));
  assert.notDeepEqual(highLow(bars.slice(0, 200), 0, Infinity), truth, "the loaded part alone is wrong");
  const r = run("previoussession", { minutes, bars, tf: 60 });
  assert.deepEqual([at(r, "h"), at(r, "l")], truth);
  const blank = run("previoussession", { minutes, bars, tf: 60, history: false });
  assert.ok(blank.plots.every(p => p.values.every(Number.isNaN)));
  assert.match(blank.status, /not fully loaded/);
  assert.equal(level(run("keylevels", { minutes, bars, tf: 60, inputs: only("showPDH") }), "PDH"), truth[0]);
  const pivots = run("pivots", { minutes, bars, tf: 60, inputs: { pivotTimeframe: "Daily" } });
  assert.deepEqual(pivots.shapes, []);
  assert.match(pivots.status, /not fully loaded/);
  const more = run("pivots", { minutes, bars: minutes.slice(-1380 * 2), tf: 60, inputs: { pivotTimeframe: "Daily" } });
  const [h, l] = truth, c = minutes.filter(m => m.t < ny("2026-10-21", "17:00")).at(-1).c;
  assert.equal(more.shapes.find(s => s.kind === "line").price, (h + l + c) / 3);
});

test("4h CME bars that straddle the session open give no session VWAP; 2h winter bars do", () => {
  const minutes = minuteHistory(winter, "NQZ6");
  const four = run("vwap", { minutes, bars: aggregate(minutes, 14400, "NQZ6"), tf: 14400 });
  assert.ok(Number.isNaN(at(four, "vwap")));
  const bars = aggregate(minutes, 7200, "NQZ6"), two = run("vwap", { minutes, bars, tf: 7200 });
  // The 17:00 ET bucket holds only trades from 18:00, so it opens the new session.
  const start = bars.findIndex(b => b.t === ny("2026-12-02", "17:00", "-05:00")), part = bars.slice(start);
  const expected = part.reduce((s, b) => s + (b.h + b.l + b.c) / 3 * b.v, 0) / part.reduce((s, b) => s + b.v, 0);
  assert.ok(Math.abs(at(two, "vwap") - expected) < 1e-6);
});

test("closed bars never repaint, and no bar sees minutes after its own end", () => {
  const minutes = minuteHistory(week, "NQZ6"), bars = aggregate(minutes, 3600, "NQZ6");
  const all = run("initialbalance", { minutes, bars, tf: 3600, inputs: { rthOnly: true } });
  const open = ny("2026-10-22", "09:30");
  for (const now of [open + 20 * M, open + 45 * M, open + 100 * M]) {
    const seen = minutes.filter(m => m.t < now), part = aggregate(seen, 3600, "NQZ6");
    const r = run("initialbalance", { minutes: seen, bars: part, tf: 3600, now, inputs: { rthOnly: true } });
    const closed = part.filter(b => b.t + H <= now).length;
    assert.deepEqual([...r.plots[0].values.slice(0, closed)], [...all.plots[0].values.slice(0, closed)]);
    assert.equal(at(r, "high"), highLow(seen, open, Math.min(now, open + H))[0], "the forming bar develops");
  }
});

test("a recording that begins after the open has no initial balance", () => {
  const minutes = minuteHistory(["2026-10-22"], "NQZ6").filter(m => m.t >= ny("2026-10-22", "09:50"));
  for (const tf of [60, 3600]) {
    const r = run("initialbalance", { minutes, bars: aggregate(minutes, tf, "NQZ6"), tf, inputs: { rthOnly: true } });
    assert.ok(r.plots.every(p => p.values.every(Number.isNaN)));
  }
  const tpo = INDICATORS.tpo.compute({ bars: minutes, tick: 0.25, symbol: "NQZ6", inputs: { rthOnly: true } });
  assert.deepEqual([tpo.profiles[0].ibHigh, tpo.profiles[0].ibLow, tpo.profiles[0].partial], [null, null, true]);
});

test("NSE futures: 15:40 and 15:45 closes, a holiday, and hourly bars from 09:15", () => {
  const symbol = "NIFTYTESTFUT", dates = ["2026-12-03", "2026-12-04", "2026-12-07", "2026-12-09"]; // the 8th is treated as closed
  const minutes = minuteHistory(dates, symbol, d => d >= "2026-12-07" ? 390 : 385);
  const ist = (d, c) => Date.parse(`${d}T${c}:00+05:30`);
  for (const tf of [60, 900, 3600, 7200]) {
    const bars = aggregate(minutes, tf, symbol), start = ist("2026-12-09", "09:15");
    const ib = run("initialbalance", { minutes, bars, tf, symbol });
    assert.deepEqual([at(ib, "high"), at(ib, "low")], highLow(minutes, start, start + H));
    const prev = run("previoussession", { minutes, bars, tf, symbol });
    assert.deepEqual([at(prev, "h"), at(prev, "l")], highLow(minutes, ist("2026-12-07", "09:15"), ist("2026-12-07", "15:45")));
    assert.equal(level(run("keylevels", { minutes, bars, tf, symbol, inputs: only("showRTHOpen") }), "RTH open"), minutes.find(m => m.t === start).o);
  }
});

test("a CME half day and the session after a holiday keep exact prior levels", () => {
  const dates = ["2026-11-25", "2026-11-26", "2026-11-27", "2026-11-30"]; // Thanksgiving week, early closes
  const minutes = minuteHistory(dates, "NQZ6", d => d === "2026-11-26" ? 19 * 60 : d === "2026-11-27" ? 19 * 60 + 15 : 23 * 60);
  const truth = highLow(minutes, ny("2026-11-26", "18:00", "-05:00"), ny("2026-11-27", "13:15", "-05:00"));
  for (const tf of [900, 3600, 7200]) {
    const r = run("previoussession", { minutes, bars: aggregate(minutes, tf, "NQZ6"), tf });
    assert.deepEqual([at(r, "h"), at(r, "l")], truth);
  }
});

test("empty and price-only histories are handled", () => {
  for (const id of ["vwap", "keylevels", "previoussession", "initialbalance", "pivots", "sessionreturns"]) {
    const r = INDICATORS[id].compute({ bars: [], tick: 0.25, symbol: "NQZ6", chartTf: 60 });
    assert.ok(r.plots.every(p => p.values.length === 0) && !r.shapes.length);
    assert.equal(INDICATORS[id].entryMinutes?.(fakeSources([], 0), [], 60, "NQZ6", 0, -1) ?? null, null);
  }
  const minutes = minuteHistory(["2026-10-20", "2026-10-21"], "NIFTY_SPOT", () => 375).map(b => ({ ...b, v: 0, bv: 0, sv: 0 }));
  assert.ok(run("vwap", { minutes, bars: minutes, tf: 60, symbol: "NIFTY_SPOT" }).plots[0].values.every(Number.isNaN));
  assert.ok(Number.isFinite(at(run("previoussession", { minutes, bars: minutes, tf: 60, symbol: "NIFTY_SPOT" }), "h")));
});

test("history requests stay bounded and are skipped on 1m bars that already hold the open", () => {
  const minutes = minuteHistory(week, "NQZ6");
  const urls = bars => run("keylevels", { minutes, bars, tf: 60 }).urls;
  assert.equal(urls(minutes).length, 1, "hourly bars only");
  assert.equal(urls(minutes.slice(-400)).length, 2, "plus one session of minutes");
  assert.ok(urls(minutes).every(u => u.startsWith("/api/bars?")));
  assert.equal(INDICATORS.keylevels.entryMinutes(fakeSources(minutes, 0), minutes, 86400, "NQZ6", 0, 10), null);
});
