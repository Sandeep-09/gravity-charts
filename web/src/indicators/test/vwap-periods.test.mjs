// VWAP by quarter, year, week to date and custom hours, and the previous period's VWAP. Prices are flat inside a
// candle (o = h = l = c), so hlc3 is the price and every expected number can be worked out by hand.
import test from "node:test";
import assert from "node:assert/strict";
import { INDICATORS } from "../index.js";

const M = 60000, H = 60 * M, DAY = 24 * H;
const bar = (t, p, v) => ({ t, o: p, h: p, l: p, c: p, v });
const run = (bars, inputs, extra) => INDICATORS.vwap.compute({ bars, inputs, tick: 0.25, symbol: "NQZ6", chartTf: 86400, ...extra });
const values = (r, id = "vwap") => Array.from(r.plots.find((p) => p.id === id).values, (v) => (Number.isNaN(v) ? null : v));
// The open of a CME trading day in winter: 18:00 New York the evening before, 23:00 UTC.
const cme = (y, m, d) => Date.UTC(y, m - 1, d) - H;

test("Quarter restarts on the first trading day of January, April, July and October", () => {
  const bars = [bar(cme(2026, 12, 30), 100, 1), bar(cme(2026, 12, 31), 110, 3), bar(cme(2027, 1, 1), 200, 1), bar(cme(2027, 1, 4), 230, 2)];
  const r = run(bars, { anchor: "Quarter", showPrevious: true });
  // The first loaded candle is not the start of the quarter, so that quarter is unknown and so is its close.
  assert.deepEqual(values(r), [null, null, 200, 220]); // (200 + 460) / 3
  assert.deepEqual(values(r, "previous"), [null, null, null, null]);
  assert.match(r.status, /Previous VWAP not fully loaded/);
});

test("Year runs across quarters and its closing VWAP carries into the next year", () => {
  const bars = [bar(cme(2024, 12, 31), 50, 1), bar(cme(2025, 1, 2), 100, 1), bar(cme(2025, 5, 1) - H, 200, 3), bar(cme(2026, 1, 2), 300, 1), bar(cme(2026, 1, 5), 500, 1)];
  const r = run(bars, { anchor: "Year", showPrevious: true });
  assert.deepEqual(values(r), [null, 100, 175, 300, 400]); // (100 + 600) / 4
  assert.deepEqual(values(r, "previous"), [null, null, null, 175, 175]);
  assert.equal(r.status, undefined);
});

test("Week to date draws only the current week, with last week's closing VWAP beside it", () => {
  // Mon 7 and Tue 8 December, then Mon 14 and Tue 15 December 2026
  const bars = [bar(cme(2026, 12, 7), 10, 1), bar(cme(2026, 12, 8), 20, 1), bar(cme(2026, 12, 14), 40, 1), bar(cme(2026, 12, 15), 70, 2)];
  assert.deepEqual(values(run(bars, { anchor: "Week" })), [10, 15, 40, 60]);
  const r = run(bars, { anchor: "Week to date", showPrevious: true });
  assert.deepEqual(values(r), [null, null, 40, 60]);
  assert.deepEqual(values(r, "previous"), [null, null, 15, 15]);
});

test("Custom hours restart each day on the New York clock and stay blank outside", () => {
  const at = (d, h, m) => Date.UTC(2026, 11, d, h + 5, m); // New York winter time
  const day = (d, p) => [bar(at(d, 9, 0), 1, 9), bar(at(d, 9, 30), p, 1), bar(at(d, 10, 0), p + 30, 2), bar(at(d, 10, 30), 1, 9)];
  const hours = { anchor: "Custom hours", startHour: 9, startMinute: 30, endHour: 10, endMinute: 30, showPrevious: true };
  const r = run([...day(14, 100), ...day(15, 200)], hours, { chartTf: 1800 });
  assert.deepEqual(values(r), [null, 100, 120, null, null, 200, 220, null]); // (100 + 260) / 3
  assert.deepEqual(values(r, "previous"), [null, null, null, null, null, 120, 120, null]);
  // the same local hours in summer are one hour earlier in UTC
  const summer = [9, 9.5, 10].map((h, i) => bar(Date.UTC(2026, 6, 14) + (h + 4) * H, 100 + i, 1));
  assert.deepEqual(values(run(summer, hours, { chartTf: 1800 })), [null, 101, 101.5]);
});

test("Custom hours use the Indian clock on NSE and may run past midnight on CME", () => {
  const ist = (h, m) => Date.UTC(2026, 11, 14, h, m) - 5.5 * H;
  const nse = [bar(ist(9, 15), 100, 1), bar(ist(9, 30), 110, 1), bar(ist(9, 45), 130, 1), bar(ist(10, 0), 999, 1)];
  assert.deepEqual(values(run(nse, { anchor: "Custom hours", startHour: 9, startMinute: 30, endHour: 10, endMinute: 0 }, { symbol: "NIFTY", chartTf: 900 })), [null, 110, 120, null]);
  const ny = (d, h) => Date.UTC(2026, 11, d, h + 5);
  const night = [bar(ny(14, 21), 1, 1), bar(ny(14, 22), 10, 1), bar(ny(14, 23), 20, 1), bar(ny(15, 0), 60, 1), bar(ny(15, 1), 1, 1)];
  assert.deepEqual(values(run(night, { anchor: "Custom hours", startHour: 22, startMinute: 0, endHour: 1, endMinute: 0 }, { chartTf: 3600 })), [null, 10, 15, 30, null]);
});

test("Custom hours are blank, with a reason, when the start is not loaded or falls inside a candle", () => {
  const at = (h, m) => Date.UTC(2026, 11, 14, h + 5, m);
  const hours = { anchor: "Custom hours", startHour: 9, startMinute: 30, endHour: 16, endMinute: 0 };
  const late = run([bar(at(9, 45), 100, 1), bar(at(10, 0), 110, 1)], hours, { chartTf: 900 });
  assert.deepEqual(values(late), [null, null]);
  assert.match(late.status, /not loaded/);
  const hourly = run([bar(at(8, 0), 90, 1), bar(at(9, 0), 100, 1), bar(at(10, 0), 110, 1)], hours, { chartTf: 3600 });
  assert.deepEqual(values(hourly), [null, null, null]);
  assert.equal(hourly.reason.kind, "interval");
  // 10:30 falls inside the 10:00 candle: it is left out, and the window's last value is not called its close
  const cut = [bar(at(8, 0), 90, 1), bar(at(9, 0), 100, 1), bar(at(10, 0), 110, 1), bar(at(9, 0) + DAY, 200, 1)];
  const r = run(cut, { ...hours, startMinute: 0, endHour: 10, endMinute: 30, showPrevious: true }, { chartTf: 3600 });
  assert.deepEqual(values(r), [null, 100, null, 200]);
  assert.deepEqual(values(r, "previous"), [null, null, null, null]);
});

test("a closed candle's VWAP does not change when more candles arrive", () => {
  const start = Date.UTC(2026, 11, 13, 23), bars = Array.from({ length: 200 }, (_, i) => bar(start + i * 15 * M, 100 + (i * 7) % 13, 1 + (i % 5)));
  for (const anchor of ["Session", "Week", "Month", "Quarter", "Year", "Custom hours"]) {
    const inputs = { anchor, showPrevious: true }, full = run(bars, inputs, { chartTf: 900 }), part = run(bars.slice(0, 120), inputs, { chartTf: 900 });
    for (const id of ["vwap", "previous"]) assert.deepEqual(values(full, id).slice(0, 120), values(part, id), `${anchor} ${id}`);
  }
});

test("empty and single-candle charts are handled for every anchor", () => {
  for (const anchor of INDICATORS.vwap.inputs.find((i) => i.name === "anchor").options) {
    assert.equal(run([], { anchor, showPrevious: true }).plots[0].values.length, 0);
    assert.equal(run([bar(cme(2026, 12, 14), 10, 1)], { anchor, showPrevious: true }).plots[0].values.length, 1);
  }
});
