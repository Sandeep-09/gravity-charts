import test from "node:test";
import assert from "node:assert/strict";
import { INDICATORS } from "../index.js";
import { keyLevelSeries } from "../parity-trend.js";
import { ema } from "../lib/math.js";
import { registerSymbolMeta } from "../../util.js";

const run = (id, ctx) => INDICATORS[id].compute({ tick: 0.25, symbol: "NQZ6", inputs: {}, ...ctx });
const bar = (t, o, h, l, c, extra = {}) => ({ t, o, h, l, c, v: 10, bv: 5, sv: 5, n: 1, ...extra });

test("MA Ribbon draws one line per length and fills between neighbours", () => {
  const bars = Array.from({ length: 40 }, (_, i) => bar(i * 60000, 10 + i, 11 + i, 9 + i, 10 + i));
  const r = run("maribbon", { bars, inputs: { fast: 5, slow: 15, step: 5, type: "SMA" } });
  assert.deepEqual(r.plots.map(p => p.id), ["ma5", "ma10", "ma15"]);
  assert.equal(r.fills.length, 2);
  assert.equal(r.plots[0].values[9], 17); // mean of closes 15..19
  const emaRibbon = run("maribbon", { bars, inputs: { fast: 5, slow: 5, step: 5, type: "EMA" } });
  assert.deepEqual([...emaRibbon.plots[0].values], [...ema(bars.map(b => b.c), 5)]);
});

test("MA Ribbon clamps an inverted range and caps the ladder at 24 lines", () => {
  const bars = Array.from({ length: 10 }, (_, i) => bar(i * 60000, 10, 11, 9, 10));
  const r = run("maribbon", { bars, inputs: { fast: 100, slow: 5, step: 1 } });
  assert.equal(r.plots.length, 1);
  const wide = run("maribbon", { bars, inputs: { fast: 1, slow: 400, step: 1 } });
  assert.equal(wide.plots.length, 24);
});

test("Cumulative Returns by Session resets at the 18:00 ET open and colours sessions", () => {
  const open = Date.UTC(2026, 9, 20, 22, 0); // Tue 20 Oct 18:00 EDT
  const bars = [bar(open - 60000, 100, 100, 100, 100), bar(open, 100, 100, 100, 110), bar(open + 60000, 110, 110, 110, 99)];
  const r = run("sessionreturns", { bars });
  const p = r.plots[0];
  assert.deepEqual([...p.values].map(v => Number.isNaN(v) ? v : +v.toFixed(9)), [NaN, 10, -1], "the first session's open is not loaded");
  assert.deepEqual(p.breaks, [1]);
  assert.notEqual(p.colors[0], p.colors[1]);
  assert.deepEqual(r.levels.map(l => l.value), [0]);
});

test("Cumulative Returns can measure from the prior close", () => {
  const open = Date.UTC(2026, 9, 20, 22, 0);
  const bars = [bar(open - 60000, 100, 100, 100, 100), bar(open, 100, 100, 100, 110), bar(open + 60000, 110, 110, 110, 99)];
  const r = run("sessionreturns", { bars, inputs: { mode: "Prior close" } });
  assert.deepEqual([...r.plots[0].values].map(v => Number.isNaN(v) ? v : +v.toFixed(9)), [NaN, 10, -1]);
});

test("Key Levels: prior day, overnight, regular open and initial balance", () => {
  const d1 = Date.UTC(2026, 9, 20, 22, 0); // session A opens Tue 18:00 ET
  const d2 = Date.UTC(2026, 9, 21, 22, 0); // session B opens Wed 18:00 ET
  const rth = Date.UTC(2026, 9, 22, 13, 30); // Thu 09:30 ET
  const bars = [
    bar(d1, 95, 100, 90, 98), bar(d1 + 3600000, 98, 105, 95, 101),
    bar(d2, 105, 110, 100, 108), bar(d2 + 3600000, 108, 112, 104, 110),
    bar(rth, 111, 115, 109, 114), bar(rth + 1800000, 114, 116, 113, 115),
  ];
  const { series } = keyLevelSeries(bars, "NQZ6", { ibMinutes: 60 });
  assert.deepEqual([...series.pdh], [NaN, NaN, 105, 105, 105, 105]);
  assert.deepEqual([...series.pdl], [NaN, NaN, 90, 90, 90, 90]);
  assert.deepEqual([...series.pdc], [NaN, NaN, 101, 101, 101, 101]);
  assert.deepEqual([...series.onh], [100, 105, 110, 112, 112, 112]);
  assert.deepEqual([...series.onl], [90, 90, 100, 100, 100, 100]);
  assert.deepEqual([...series.rtho], [NaN, NaN, NaN, NaN, 111, 111]);
  assert.deepEqual([...series.ibh], [NaN, NaN, NaN, NaN, 115, 116]);
  assert.deepEqual([...series.ibl], [NaN, NaN, NaN, NaN, 109, 109]);
  const res = run("keylevels", { bars });
  const lines = res.shapes.filter(s => s.kind === "line");
  const labels = res.shapes.filter(s => s.kind === "label");
  assert.ok(lines.length >= 8);
  assert.ok(labels.some(l => l.text.startsWith("PDH 105")));
  assert.ok(labels.some(l => l.text.startsWith("IB high 116")));
  assert.ok(lines.every(l => l.i2 >= l.i), "segments are forward in time");
  assert.ok(lines.some(l => l.extend), "the newest segment reaches the right edge");
  const off = run("keylevels", { bars, inputs: { showIB: false, showONH: false } });
  assert.ok(!off.shapes.some(s => s.text && (s.text.startsWith("IB") || s.text.startsWith("ONH"))));
  const noLabels = run("keylevels", { bars, inputs: { showLabels: false, showValues: false } });
  assert.equal(noLabels.shapes.filter(s => s.kind === "label").length, 0);
});

test("Key Levels work for NSE sessions too", () => {
  registerSymbolMeta({ root: "EQ:SBIN", provider: "Dhan", tz: "Asia/Kolkata" });
  const day = Date.parse("2026-10-23T09:15:00+05:30");
  const prev = day - 86400000;
  const bars = [bar(prev, 100, 105, 95, 102), bar(prev + 3600000, 102, 107, 99, 106), bar(day, 106, 108, 104, 107)];
  const { series } = keyLevelSeries(bars, "EQ:SBIN", { ibMinutes: 60 });
  assert.equal(series.pdh[2], 107);
  assert.equal(series.pdl[2], 95);
});
