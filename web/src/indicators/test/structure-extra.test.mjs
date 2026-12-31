import test from "node:test";
import assert from "node:assert/strict";
import { INDICATORS } from "../index.js";
import {
  breakoutEvents, breakoutRetest, candlePattern, candlePatterns, chartPatternEvents, chartPatterns, fairValueGap, fairValueGaps, gapFill,
  liquiditySweeps, nakedLevelList, nakedLevels, rangeBoxes, ranges, sessionGaps, sessionSweepEvents, sessionSweeps, structureEvents,
  structureExtraIndicators, structureShift, sweepEvents, swings,
} from "../structure-extra.js";
import { assertNoRepaint, candles, run } from "./no-repaint.mjs";
import { aggregate, minuteHistory } from "./sessions.mjs";
import { assertShape } from "./shape-contract.mjs";
import { synth } from "./synth.mjs";
import { isNseSymbol } from "../../util.js";

const { bars } = synth(2000);
const hl = rows => candles(rows.map(([h, l, c]) => [c, h, l, c]));
/** Candles that walk along `points` in steps of 1, each reaching 0.5 either side of its close. */
function walkTo(points, lead = 0) {
  const closes = Array(lead).fill(points[0]);
  points.forEach((p, k) => { if (!k) closes.push(p); else for (let c = closes.at(-1); c !== p;) closes.push(c += Math.sign(p - c)); });
  return candles(closes.map(c => [c, c + 0.5, c - 0.5, c]));
}

test("every definition runs on defaults, on no candles and on its largest inputs", () => {
  assert.equal(new Set(structureExtraIndicators.map(d => d.id)).size, 10);
  for (const def of structureExtraIndicators) {
    assert.ok(!INDICATORS[def.id] || INDICATORS[def.id].title === def.title, `${def.id} is taken`);
    for (const s of run(def, bars).shapes) assertShape(s, bars);
    const none = run(def, []);
    assert.equal(none.reason.kind, "empty");
    run(def, bars.slice(0, 1)); run(def, bars.slice(0, 3));
    run(def, bars.slice(0, 400), { inputs: Object.fromEntries(def.inputs.filter(i => i.type === "number").map(i => [i.name, i.max])) });
    for (const i of def.inputs) if (i.type === "color[]") for (const c of i.default) assert.match(c, /^theme:/);
  }
});

test("shapes are capped, and the newest are kept", () => {
  for (const def of structureExtraIndicators) {
    if (!def.inputs.some(i => i.name === "maxMarks")) continue;
    const all = run(def, bars, { inputs: { maxMarks: 300, minSize: 0 } }).shapes, few = run(def, bars, { inputs: { maxMarks: 2, minSize: 0 } }).shapes;
    assert.ok(few.length <= 14 && few.length <= all.length, `${def.id}: ${few.length}`);
    if (all.length) assert.deepEqual(few.at(-1), all.at(-1));
  }
});

test("swings: strict on the left, level allowed on the right, known only `right` bars later", () => {
  const b = hl([[5, 1, 3], [6, 2, 4], [9, 3, 5], [9, 3, 5], [7, 4, 5], [6, 4, 5]]);
  assert.deepEqual(swings(b, 2, 2), [{ high: true, i: 2, price: 9, at: 4 }]);
  assert.deepEqual(swings(b, 2, 2, 4), []); // bar 4 has not closed
});

test("sweeps: past the level and back inside; a close beyond ends the level", () => {
  const b = hl([[5, 4, 4.5], [8, 4, 5], [6, 4, 5], [7, 4, 5], [8.5, 4, 7.5], [9, 5, 8.2], [9.5, 5, 6], [7, 5, 6], [10, 5, 9.2]]);
  // left 1, right 1. Swing highs: 8 at bar 1 (known at 2) and 9.5 at bar 6 (known at 7).
  // Bar 4 reaches 8.5 and closes 7.5: swept. Bar 5 finds nothing left. Bar 8 reaches 10, closes 9.2 < 9.5: swept.
  assert.deepEqual(sweepEvents(b, { left: 1, right: 1 }).filter(e => e.high), [
    { i: 4, high: true, price: 8, from: 1, at: 2, count: 1 }, { i: 8, high: true, price: 9.5, from: 6, at: 7, count: 1 },
  ]);
  const closedAbove = hl([[5, 4, 4.5], [8, 4, 5], [6, 4, 5], [9, 4, 8.5], [9.5, 4, 7]]);
  assert.deepEqual(sweepEvents(closedAbove, { left: 1, right: 1 }).filter(e => e.high), []);
});

test("sweeps: one candle taking two lows gives the lower one", () => {
  const b = hl([[9, 5, 7], [9, 2, 7], [9, 5, 7], [9, 3, 7], [9, 5, 7], [9, 1, 7]]);
  assert.deepEqual(sweepEvents(b, { left: 1, right: 1 }).filter(e => !e.high), [{ i: 5, high: false, price: 2, from: 1, at: 2, count: 2 }]);
  const r = run(liquiditySweeps, b, { inputs: { left: 1, right: 1 } });
  const mark = r.shapes.find(s => s.kind === "triangle-up");
  assert.equal(mark.tooltip, "Swept the swing low at 2.00, with 1 more\n4 candles after it, confirmed 1 candle after it");
  assert.equal(r.status, "Swings are confirmed 1 candle later");
});

test("fair value gaps: the zone, the confirming candle and each way to fill it", () => {
  // Fourteen candles 2 tall make the average range 2. Then 12-13, 12-16, 15-17: gap 13 to 15 at bar 16.
  const lead = Array(14).fill([12, 10, 11]);
  const b = hl([...lead, [13, 12, 12.5], [16, 12, 15.5], [17, 15, 16], [17, 14.5, 16], [17, 14, 16], [17, 13, 16]]);
  const at = fill => fairValueGaps(b, { minSize: 0.25, fill }).map(g => [g.i, g.up, g.low, g.high, g.filled]);
  assert.deepEqual(at("Any touch"), [[16, true, 13, 15, 17]]);
  assert.deepEqual(at("Middle"), [[16, true, 13, 15, 18]]);
  assert.deepEqual(at("Full gap"), [[16, true, 13, 15, 19]]);
  assert.deepEqual(fairValueGaps(b, { minSize: 1.5, fill: "Full gap" }), []);
  const open = run(fairValueGap, b.slice(0, 18)).shapes[0], done = run(fairValueGap, b).shapes[0];
  assert.deepEqual([open.t, open.t2], [b[16].t, undefined]);
  assert.deepEqual([done.t, done.t2], [b[16].t, b[19].t]);
});

test("fair value gaps: filled exactly when a slow, plain reading says so", () => {
  for (const fill of ["Any touch", "Middle", "Full gap"]) for (const g of fairValueGaps(bars, { minSize: 0, fill })) {
    const depth = { "Any touch": 0, Middle: 0.5, "Full gap": 1 }[fill] * (g.high - g.low);
    assert.equal(g.filled, bars.findIndex((b, i) => i > g.i && (g.up ? b.l <= g.high - depth : b.h >= g.low + depth)));
  }
});

test("breakout and retest: the nearer of two levels breaks first", () => {
  // left 1, right 1. Swing high 8 at bar 1; bar 3 wicks to 9 but closes under, making a second swing high.
  const rows = [[5, 4, 4.5], [8, 4, 5], [6, 4, 5], [9, 4, 7], [7, 5, 6], [8.8, 6, 8.5], [9, 8.2, 8.9], [9, 7.9, 8.4], [9, 7, 8.6]];
  const events = breakoutEvents(hl(rows), { left: 1, right: 1, wait: 10, tolerance: 0 }).filter(e => e.up);
  assert.deepEqual(events.map(e => [e.kind, e.i, e.price, e.broke]), [["break", 5, 8, 5], ["retest", 7, 8, 5]]);
  assert.deepEqual(breakoutEvents(hl(rows), { left: 1, right: 1, wait: 1, tolerance: 0 }).filter(e => e.up).map(e => e.kind), ["break"]);
  rows[6] = [8.6, 7, 7.5]; // closes back under the level: no longer a breakout to retest
  assert.deepEqual(breakoutEvents(hl(rows), { left: 1, right: 1, wait: 10, tolerance: 0 }).filter(e => e.up && e.kind === "retest"), []);
});

test("structure: a first break, one more the same way, then a shift", () => {
  const b = walkTo([10, 13, 11, 15, 13, 17, 12]);
  // Swing highs 13.5 (bar 3) and 15.5 (bar 9), lows 10.5 (bar 5) and 12.5 (bar 11).
  // Closes: 14 at bar 8, 16 at bar 14, then 12 at bar 20 under the 12.5 low.
  const events = structureEvents(b, { left: 1, right: 1 });
  assert.deepEqual(events.map(e => [e.i, e.up, e.price, e.shift]), [[8, true, 13.5, false], [14, true, 15.5, false], [20, false, 12.5, true]]);
  const r = run(structureShift, b, { inputs: { left: 1, right: 1, showBreaks: false } });
  assert.deepEqual(r.shapes.filter(s => s.kind === "label").map(s => [s.i, s.text]), [[20, "Shift"]]);
});

test("ranges: bounds fixed when confirmed, ended by a close outside", () => {
  // Every candle is 2 tall, so the average range is 2 from bar 13 on. Bars 11-13 span 10 to 12.
  const b = hl([...Array(15).fill([12, 10, 11]), [12.5, 10.5, 11.5], [13, 11, 12.5], [14, 12, 13], [15, 13, 14]]);
  assert.deepEqual(ranges(b, { length: 3, width: 1 }), [{ i: 13, low: 10, high: 12, broke: 16, up: true }]);
  const r = run(rangeBoxes, b, { inputs: { length: 3, width: 1 } });
  assert.deepEqual([r.shapes[0].t, r.shapes[0].t2, r.shapes[1].i], [b[13].t, b[16].t, 16]);
});

test("candle patterns: each shape, and a near miss", () => {
  const is = (kind, rows, range = 2) => { const b = candles(rows); return candlePattern(kind, b, b.length - 1, range)?.name ?? null; };
  assert.equal(is("doji", [[10, 11, 9, 10.1]]), "Doji");
  assert.equal(is("doji", [[10, 11, 9, 10.5]]), null);
  assert.equal(is("engulf", [[11, 11.2, 9.8, 10], [9.9, 11.6, 9.7, 11.5]]), "Engulfing");
  assert.equal(is("engulf", [[11, 11.2, 9.8, 10], [10.2, 11.6, 9.7, 11.5]]), null);
  assert.equal(is("inside", [[10, 12, 8, 11], [10, 11, 9, 10.5]]), "Inside");
  const fall = [[20, 20.5, 19.5, 20], [19, 19.5, 18.5, 19], [18, 18.5, 17.5, 18], [17, 17.5, 16.5, 17], [16, 16.5, 15.5, 16]];
  assert.equal(is("pin", [...fall, [15.6, 16, 13, 15.8]]), "Hammer");
  assert.equal(is("pin", [...fall.toReversed(), [15.6, 16, 13, 15.8]]), null); // after a rise
  assert.equal(is("pin", [...fall.toReversed(), [20.4, 23, 20, 20.2]]), "Shooting star");
  assert.equal(is("star", [[14, 14.2, 11.8, 12], [11.9, 12.2, 11.5, 11.8], [12, 13.8, 11.9, 13.6]]), "Morning star");
  assert.equal(is("star", [[14, 14.2, 11.8, 12], [11.9, 12.2, 11.5, 11.8], [12, 13, 11.9, 12.8]]), null); // not past the middle
  assert.equal(is("star", [[12, 14.2, 11.8, 14], [14.1, 14.5, 13.9, 14.2], [14, 14.1, 12, 12.4]]), "Evening star");
  assert.equal(is("three", [[10, 11.6, 9.9, 11.5], [11, 12.6, 10.9, 12.5], [12, 13.6, 11.9, 13.5]]), "Three soldiers");
  assert.equal(is("three", [[13.5, 13.6, 11.9, 12], [12.5, 12.6, 10.9, 11], [11.5, 11.6, 9.9, 10]]), "Three crows");
  assert.equal(is("three", [[10, 11.6, 9.9, 11.5], [11, 12.6, 10.9, 12.5], [12.6, 14, 12.5, 13.9]]), null); // opened outside
});

const shape = { left: 2, right: 2, tolerance: 0.6, minHeight: 2, wait: 40 };

test("chart patterns: double top at the close under its neckline", () => {
  // Average range about 1.5. Tops at 20 and 20, the low between at 15 (candle low 14.5).
  const b = walkTo([10, 20, 15, 20, 12], 15), events = chartPatternEvents(b, shape);
  assert.deepEqual(events.map(e => [e.name, e.up, b[e.i].c]), [["Double top", false, 14]]);
  assert.deepEqual(events[0].points.map(p => p.price), [20.5, 14.5, 20.5]);
  assert.equal(events[0].at - events[0].last, 2);
  assert.deepEqual(chartPatternEvents(walkTo([10, 20, 15, 20, 17, 25, 12], 15), shape).filter(e => e.name === "Double top"), []); // new high first
  const up = walkTo([30, 20, 25, 20, 28], 15);
  assert.deepEqual(chartPatternEvents(up, shape).map(e => [e.name, e.up, up[e.i].c]), [["Double bottom", true, 26]]);
});

test("chart patterns: head and shoulders and its mirror", () => {
  const top = walkTo([10, 20, 15, 24, 15, 20, 10], 15), low = walkTo([30, 20, 25, 16, 25, 20, 30], 15);
  assert.deepEqual(chartPatternEvents(top, shape).map(e => [e.name, e.up, top[e.i].c]), [["Head and shoulders", false, 14]]);
  assert.deepEqual(chartPatternEvents(low, shape).map(e => [e.name, e.up, low[e.i].c]), [["Inverse head and shoulders", true, 26]]);
});

test("chart patterns: a triangle breaks where price closes past the sloping edge", () => {
  const b = walkTo([10, 30, 14, 26, 18, 28], 15), events = chartPatternEvents(b, shape).filter(e => e.name === "Triangle");
  // Highs 30.5 at bar 35 and 26.5 at bar 63 fall 1/7 a bar. Closes rise from 18 at bar 71:
  // bar 77: 24 against 24.5, bar 78: 25 against 24.36.
  assert.deepEqual(events.map(e => [e.i, e.up, b[e.i].c]), [[78, true, 25]]);
});

// ------------------------------------------------------------------ sessions

const SYMBOL = "NQZ6";
const flat = (list, price) => { for (const b of list) Object.assign(b, { o: price, h: price + 1, l: price - 1, c: price }); };
function threeDays() {
  const dates = ["2026-10-20", "2026-10-21", "2026-10-22"], all = minuteHistory(dates, SYMBOL);
  const size = all.length / 3, days = [0, 1, 2].map(k => all.slice(k * size, (k + 1) * size));
  return { all, days };
}

test("session gaps: from the last close to the next open, filled at the last close", () => {
  const { all, days } = threeDays();
  flat(days[0], 100); flat(days[1], 110); flat(days[2], 108);
  days[1][30].l = 99.5;
  const gaps = sessionGaps(all, { minPct: 0.1 }, { symbol: SYMBOL, step: 60000 });
  assert.deepEqual(gaps.map(g => [g.i, g.up, g.from, g.to, +g.pct.toFixed(4), g.filled]), [
    [days[0].length, true, 100, 110, 10, days[0].length + 30], [days[0].length * 2, false, 110, 108, -1.8182, -1],
  ]);
  const r = run(gapFill, all, { symbol: SYMBOL });
  assert.deepEqual(r.shapes.map(s => s.text), ["Gap up 10.00%", "Gap filled", "Gap down 1.82%"]);
  assert.equal(r.shapes[1].tooltip, "Filled 30 candles after the open");
});

test("session sweeps: first time only, and not after a close beyond", () => {
  const { all, days } = threeDays(), n = days[0].length;
  days.forEach(d => flat(d, 100)); // every day spans 99 to 101
  days[1][40].h = 101.5; days[1][50].h = 102; // the second pass is not marked
  Object.assign(days[1][60], { l: 98, c: 98.5 }); days[1][70].l = 97; // closed under the low first
  const got = sessionSweepEvents(all, SYMBOL, { showDay: true, showWeek: false, showNight: false }, { chartTf: 60 });
  assert.deepEqual(got.map(e => [e.i, e.name, e.price, e.start]), [[n + 40, "Prior day high", 101, n]]);
});

test("session sweeps: the overnight range counts from the regular open", () => {
  const { all, days } = threeDays(), n = days[0].length;
  days.forEach(d => flat(d, 100));
  // 18:00 to 09:30 New York is 930 minutes. New overnight highs are not sweeps of the overnight high.
  days[1][100].h = 103; days[1][929].h = 104; days[1][940].h = 105;
  const got = sessionSweepEvents(all, SYMBOL, { showDay: false, showWeek: false, showNight: true }, { chartTf: 60 });
  assert.deepEqual(got.map(e => [e.i, e.name, e.price, e.start]), [[n + 940, "Overnight high", 104, n + 930]]);
});

test("naked levels: known when the day is over, ended by the first touch", () => {
  const { all, days } = threeDays(), n = days[0].length;
  flat(days[0], 100); flat(days[1], 110); flat(days[2], 120);
  days[0][5].h = 105; days[1][200].l = 104; // day one high 105, touched on day two
  const got = nakedLevelList(all, { anchor: "session", periodsBack: 20 }, { symbol: SYMBOL, step: 60000 });
  assert.deepEqual(got.map(v => [v.i, v.field, v.price, v.touched]), [
    [n, "h", 105, n + 200], [n, "l", 99, -1], [n, "c", 100, -1], [2 * n, "h", 111, -1], [2 * n, "l", 104, -1], [2 * n, "c", 110, -1],
  ]);
  const only = run(nakedLevels, all, { symbol: SYMBOL, inputs: { showTouched: false } });
  assert.equal(only.shapes.filter(s => s.kind === "line" && s.extend).length, 5);
  assert.equal(run(nakedLevels, all.slice(3, n + 9), { symbol: SYMBOL }).reason.detail, "No finished day or week is fully loaded."); // day one starts late
});

// ------------------------------------------------------------------ no repainting

test("no repainting: every mark appears on its confirming candle and never changes after", () => {
  const plain = synth(260, { seed: 11 }).bars, small = { left: 3, right: 2, maxMarks: 300 };
  const cases = [
    [liquiditySweeps, small], [fairValueGap, { minSize: 0, maxMarks: 300 }], [breakoutRetest, small], [structureShift, { ...small, showSwings: true }],
    [rangeBoxes, { length: 8, width: 2.5, maxMarks: 300 }], [candlePatterns, { doji: true, inside: true, maxMarks: 300 }],
    [chartPatterns, { ...small, minHeight: 1, tolerance: 1 }],
  ];
  for (const [def, inputs] of cases) {
    const seen = assertNoRepaint(def, plain, { inputs });
    assert.ok(seen >= 8, `${def.id}: only ${seen} marks to judge by`);
  }
});

test("no repainting: session studies across two session opens", () => {
  // Half-hour candles over six days, from a seeded walk that jumps 5 points at each open.
  const steps = synth(6 * 46, { seed: 21 }).bars, times = minuteHistory(["2026-10-19", "2026-10-20", "2026-10-21", "2026-10-22", "2026-10-23", "2026-10-26"], SYMBOL).filter(b => b.t % 1800000 === 0);
  const list = times.map((b, i) => {
    const x = steps[i], jump = 5 * (Math.floor(i / 46) % 2);
    return { ...x, t: b.t, o: x.o + jump, h: x.h + jump, l: x.l + jump, c: x.c + jump };
  });
  assert.equal(list.length, 276);
  for (const def of [sessionSweeps, gapFill, nakedLevels]) {
    const seen = assertNoRepaint(def, list, { symbol: SYMBOL, tf: 1800, inputs: { minPct: 0 } });
    assert.ok(seen >= 4, `${def.id}: only ${seen} marks to judge by`);
  }
});

test("no repainting: NSE sessions, where there is no overnight range", () => {
  const symbol = "NIFTY", dates = ["2026-10-19", "2026-10-20", "2026-10-21", "2026-10-22"];
  const list = aggregate(minuteHistory(dates, symbol, () => 375), 300, symbol);
  assert.ok(isNseSymbol(symbol));
  assert.equal(list.length, 300);
  for (const b of list) if (b.t >= list[150].t) for (const k of ["o", "h", "l", "c"]) b[k] += 20; // one opening gap
  for (const def of [sessionSweeps, gapFill, nakedLevels]) assertNoRepaint(def, list, { symbol, tf: 300, inputs: { minPct: 0.05 } });
  assert.equal(run(gapFill, list, { symbol, tf: 300, inputs: { minPct: 0.05 } }).shapes[0].t, list[150].t);
  assert.equal(new Set(run(nakedLevels, list, { symbol, tf: 300 }).shapes.map(s => s.t)).size, 3);
});

test("the no-repaint check fails on a study that marks a swing where it happened", () => {
  const cheat = { ...structureShift, compute: ({ bars: b }) => ({ plots: [], shapes: swings(b, 3, 2).map(s => ({ kind: "circle", i: s.i, t: b[s.i].t, price: s.price })) }) };
  assert.throws(() => assertNoRepaint(cheat, synth(60).bars), /not on the candle that confirmed it/);
});
