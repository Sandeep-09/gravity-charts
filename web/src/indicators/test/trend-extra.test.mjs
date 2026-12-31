import test from "node:test";
import assert from "node:assert/strict";
import { INDICATORS } from "../index.js";
import {
  alignmentSeries, alligator, alligatorSeries, chandelier, chandelierSeries, closedCount, crosses, gator, higherBars,
  maCross, sinewave, sinewaveSeries, timeframeMatrix, trendAlignment, trendExtraIndicators, trendStates, volumeZone, vzoSeries,
} from "../trend-extra.js";
import { assertNoRepaint, candles, run } from "./no-repaint.mjs";
import { assertShape } from "./shape-contract.mjs";
import { synth } from "./synth.mjs";

const { bars } = synth(1500);
const flat = closes => candles(closes.map(c => [c, c, c, c]));
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} is not ${b}`);

test("every definition runs on defaults, on no candles and on its largest inputs", () => {
  assert.equal(new Set(trendExtraIndicators.map(d => d.id)).size, 8);
  for (const def of trendExtraIndicators) {
    assert.ok(!INDICATORS[def.id] || INDICATORS[def.id].title === def.title, `${def.id} is taken`);
    const r = run(def, bars);
    for (const p of r.plots) { assert.equal(p.values.length, bars.length); assert.ok(p.values.some(Number.isFinite), `${def.id} ${p.id}`); }
    for (const s of r.shapes) assertShape(s, bars);
    run(def, []); run(def, bars.slice(0, 1)); run(def, bars.slice(0, 3));
    run(def, bars.slice(0, 200), { inputs: Object.fromEntries(def.inputs.filter(i => i.type === "number").map(i => [i.name, i.max])) });
  }
});

test("default colours are theme roles", () => {
  for (const def of trendExtraIndicators) for (const i of def.inputs) if (i.type === "color[]") {
    for (const c of i.default) assert.match(c, /^theme:/);
    assert.equal(i.labels.length, i.default.length);
  }
});

test("closedCount: the newest candle needs a clock past its end", () => {
  const b = flat([1, 2, 3]);
  assert.equal(closedCount(b, 60000), 2);
  assert.equal(closedCount(b, 60000, b[2].t + 59999), 2);
  assert.equal(closedCount(b, 60000, b[2].t + 60000), 3);
  assert.equal(closedCount([], 60000), 0);
});

test("crosses: a touch is not a cross, and the side is remembered through it", () => {
  const zero = [0, 0, 0, 0, 0, 0, 0];
  assert.deepEqual(crosses([NaN, 1, 0, 1, 0, -1, 2], zero), [{ i: 5, up: false }, { i: 6, up: true }]);
  assert.deepEqual(crosses([NaN, 1, 0, 1, 0, -1, 2], zero, 6), [{ i: 5, up: false }]);
});

test("alligator: smoothed averages moved forward, with the rest past the last bar", () => {
  // Length 2 over 2 4 8 8: seed (2+4)/2 = 3, then (3+8)/2 = 5.5, then (5.5+8)/2 = 6.75. Shift 1.
  const s = alligatorSeries(flat([2, 4, 8, 8]), { jawLength: 2, jawShift: 1, teethLength: 1, teethShift: 0, lipsLength: 2, lipsShift: 2 });
  assert.deepEqual([...s.jaw.values], [NaN, NaN, 3, 5.5]);
  assert.deepEqual(s.jaw.ext, [6.75]);
  assert.deepEqual([...s.teeth.values], [2, 4, 8, 8]);
  assert.deepEqual(s.teeth.ext, []);
  assert.deepEqual([...s.lips.values], [NaN, NaN, NaN, 3]);
  assert.deepEqual(s.lips.ext, [5.5, 6.75]);
});

test("gator: gaps above and below zero, coloured by growth", () => {
  const inputs = { colors: ["G", "S"], jawLength: 2, jawShift: 0, teethLength: 1, teethShift: 0, lipsLength: 2, lipsShift: 0 };
  // Jaw and lips NaN 3 5.5 6.75, teeth 2 4 8 8: gaps 1, 2.5, 1.25.
  const [upper, lower] = run(gator, flat([2, 4, 8, 8]), { inputs }).plots;
  assert.deepEqual([...upper.values], [NaN, 1, 2.5, 1.25]);
  assert.deepEqual([...lower.values], [NaN, -1, -2.5, -1.25]);
  assert.deepEqual(upper.colors.slice(2), ["G", "S"]);
  assert.deepEqual(lower.colors.slice(2), ["G", "S"]);
});

test("chandelier: stops ratchet and turn on a close beyond them", () => {
  // Length 1, one range away, no wicks: the true range is the close-to-close move.
  // bar  close  range  long = c - range   short = c + range
  //  0    10     0      10                 10
  //  1    12     2      10                 14
  //  2    13     1      12                 min 14, 14 = 14
  //  3    12.5   .5     max 12, 12 = 12    min 13, 14 = 13
  //  4    11     1.5    max 9.5, 12 = 12   12.5; close 11 < long stop 12, so short
  //  5    12     1      11 (close 4 was not above 12)  min 13, 12.5 = 12.5
  //  6    13     1      12                 14 -> 12.5; close 13 > 12.5, so long
  const b = flat([10, 12, 13, 12.5, 11, 12, 13]);
  const s = chandelierSeries(b, { length: 1, mult: 1, useClose: true });
  assert.deepEqual([...s.long], [10, 10, 12, 12, 12, 11, 12]);
  assert.deepEqual([...s.short], [10, 14, 14, 13, 12.5, 12.5, 12.5]);
  assert.deepEqual([...s.dir], [1, 1, 1, 1, -1, -1, 1]);
  const r = run(chandelier, b, { inputs: { length: 1, mult: 1 } });
  assert.deepEqual(r.shapes.map(x => [x.i, x.kind]), [[4, "triangle-down"], [6, "triangle-up"]]);
  assert.ok(Number.isNaN(r.plots[0].values[4]) && Number.isNaN(r.plots[1].values[6]));
});

test("MA cross: marks the crossing candle only once it has closed", () => {
  const b = flat([5, 4, 3, 6, 7, 2]);
  const inputs = { fastType: "SMA", fastLength: 1, slowType: "SMA", slowLength: 2 };
  // Average of 2: 4.5 3.5 4.5 6.5 4.5, so the close is below, below, above, above, below.
  assert.deepEqual(run(maCross, b, { inputs }).shapes.map(s => [s.i, s.kind]), [[3, "triangle-up"], [5, "triangle-down"]]);
  assert.deepEqual(run(maCross, b, { inputs, asOf: b[5].t }).shapes.map(s => s.i), [3]);
  assert.deepEqual(run(maCross, b, { inputs: { ...inputs, maxMarks: 1 } }).shapes.map(s => s.i), [5]);
});

test("trend alignment: counts ordered steps", () => {
  // Averages of 1, 2, 3 and 4 candles. Rising: price equals the first, the other three steps point up = 75.
  assert.equal(alignmentSeries(flat([1, 2, 3, 4]), "SMA", [1, 2, 3, 4])[3], 75);
  // Averages of 2, 3, 4 on 1 2 3 9: 9 > 6 > 14/3 > 15/4, all three up.
  assert.equal(alignmentSeries(flat([1, 2, 3, 9]), "SMA", [2, 3, 4])[3], 100);
  assert.equal(alignmentSeries(flat([9, 3, 2, 1]), "SMA", [2, 3, 4])[3], -100);
  assert.ok(Number.isNaN(alignmentSeries(flat([1, 2, 3, 9]), "SMA", [2, 3, 4])[2]));
  const typedBackwards = run(trendAlignment, bars, { inputs: { length1: 100, length2: 50, length3: 20, length4: 10 } });
  assert.deepEqual(typedBackwards.plots[0].values, run(trendAlignment, bars).plots[0].values);
});

test("higher candles: only closed ones are used, and a cut-off first one is dropped", () => {
  // 1-minute bars from 13:03. The 13:00 candle is incomplete; 13:05 closes with the 13:09 bar, 13:10 with 13:14.
  const b = candles(Array.from({ length: 12 }, (_, i) => [i, i + 1, i - 1, i]), { start: Date.UTC(2026, 9, 19, 13, 3) });
  const { list, index } = higherBars(b, 300, { asOf: b[11].t + 60000 });
  assert.deepEqual([...index], [-1, -1, -1, -1, -1, -1, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(list.map(x => [x.o, x.h, x.l, x.c, x.v]), [[2, 7, 1, 6, 5], [7, 12, 6, 11, 5]]);
  assert.equal(higherBars(b, 300, { asOf: b[11].t + 1 }).index[11], 0);
});

test("higher candles: a candle with no last bar closes when the next one starts", () => {
  const b = candles([1, 2, 3, 4, 5, 6].map(c => [c, c, c, c])).filter((_, i) => i !== 4); // 13:04 never traded
  assert.deepEqual([...higherBars(b, 300, { asOf: b[4].t + 60000 }).index], [-1, -1, -1, -1, 0]);
});

test("trend states: close against slow, fast against slow", () => {
  // Fast 1, slow 2 (seed average of 2, then k = 2/3): slow = NaN 1.5 2.5 1.5
  assert.deepEqual([...trendStates([1, 2, 3, 1], 1, 2)], [NaN, 1, 1, -1]);
  // Fast 2, slow 3 on 1 5 6 4.2: fast 3, 5, 4.4667; slow 4, 4.1: close and fast both above.
  assert.deepEqual([...trendStates([1, 5, 6, 4.2], 2, 3)], [NaN, NaN, 1, 1]);
  // On 1 5 6 4: slow 4 exactly, so the close says neither.
  assert.deepEqual([...trendStates([1, 5, 6, 4], 2, 3)], [NaN, NaN, 1, 0]);
});

test("timeframe matrix: names what it cannot show", () => {
  const r = run(timeframeMatrix, bars, { inputs: { frame1: "1m", frame2: "5m", frame3: "4h", frame4: "Off" } });
  assert.deepEqual(r.shapes.map(s => [s.text, s.price]), [["5m", 0.5], ["1m", 1.5]]); // shortest on top
  assert.equal(r.fills.length, 2);
  assert.match(r.status, /4h: not enough history/);
  const five = run(timeframeMatrix, bars, { tf: 300, inputs: { frame1: "1m", frame2: "Off", frame3: "Off", frame4: "Off" } });
  assert.equal(five.reason.kind, "empty");
  assert.match(five.reason.detail, /1m: not a multiple/);
});

test("volume zone: volume signed by the close-to-close move", () => {
  const b = candles([[1, 1, 1, 1, 9], [2, 2, 2, 2, 10], [1, 1, 1, 1, 30], [1, 1, 1, 1, 20], [3, 3, 3, 3, 60]]);
  // Signed 10 -30 0 60, total 10 30 20 60, averages of 2 with k = 2/3.
  // signed: -10, -10/3, 350/9   total: 20, 20, 140/3
  const v = vzoSeries(b, 2);
  assert.ok(Number.isNaN(v[0]) && Number.isNaN(v[1]));
  near(v[2], -50); near(v[3], -100 / 6); near(v[4], (100 * 350 / 9) / (140 / 3));
  const none = run(volumeZone, b.map(x => ({ ...x, v: 0 })));
  assert.deepEqual([none.plots.length, none.reason.text], [0, "Needs volume"]);
});

test("sinewave: finds the length and phase of a clean cycle", () => {
  for (const p of [12, 20, 30]) {
    const b = flat(Array.from({ length: 400 }, (_, i) => 100 + 5 * Math.sin((2 * Math.PI * i) / p)));
    const { sine, lead, cycle } = sinewaveSeries(b);
    assert.ok(Number.isNaN(sine[62]) && Number.isFinite(sine[63]));
    for (let i = 300; i < 400; i++) {
      near(cycle[i], p, 1);
      near(sine[i], Math.sin((2 * Math.PI * i) / p), 0.25);
      near(lead[i], Math.sin((2 * Math.PI * i) / p + Math.PI / 4), 0.25);
    }
  }
  assert.match(run(sinewave, bars).status, /^Cycle: \d+ candles$/);
});

test("no repainting: marks and closed values stay as they first appeared", () => {
  const live = synth(420, { seed: 7 }).bars;
  assert.ok(assertNoRepaint(maCross, live, { lines: true, inputs: { maxMarks: 300 } }) > 5);
  assert.ok(assertNoRepaint(chandelier, live, { lines: true, inputs: { length: 10, mult: 2, maxMarks: 300 } }) > 5);
  for (const def of [alligator, gator, trendAlignment, volumeZone, sinewave]) assertNoRepaint(def, live.slice(0, 200), { lines: true });
});

test("no repainting: the matrix changes a row only when a candle of that timeframe closes", () => {
  const live = synth(260, { seed: 3 }).bars, inputs = { frame1: "5m", frame2: "15m", frame3: "Off", frame4: "Off", fastLength: 2, slowLength: 4 };
  const seen = new Map();
  for (let n = 80; n <= live.length; n++) {
    const last = live[n - 1];
    for (const asOf of [last.t + 1, last.t + 60000]) {
      const r = run(timeframeMatrix, live.slice(0, n), { inputs, asOf });
      r.fills.forEach((f, k) => {
        const old = seen.get(k);
        const end = asOf === last.t + 1 ? n - 1 : n; // the forming candle may still change
        if (old) assert.deepEqual(f.colors.slice(0, old.length), old, `row ${k} at ${n}`);
        seen.set(k, f.colors.slice(0, end));
        const minutes = k === 0 ? 15 : 5;
        for (let i = 60; i < end; i++) if (f.colors[i] !== f.colors[i - 1]) assert.equal((live[i].t / 60000 + 1) % minutes, 0);
      });
    }
  }
  assert.equal(seen.size, 2);
});

test("higher-timeframe stochastic: the existing one already uses closed candles only", () => {
  const live = synth(420, { seed: 5 }).bars;
  const inputs = { timeframe: "5m", waitForClose: true };
  let old = [];
  for (let n = 150; n <= live.length; n++) {
    const last = live[n - 1];
    const k = Array.from(INDICATORS.stoch.compute({ bars: live.slice(0, n), inputs, symbol: "NQZ6", tick: 0.25, chartTf: 60, asOf: last.t + 60000 }).plots[0].values);
    assert.deepEqual(k.slice(0, old.length), old);
    old = k;
  }
  assert.ok(old.some(Number.isFinite));
});
