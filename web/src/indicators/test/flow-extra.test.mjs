// Order-flow studies of flow-extra.js: hand-worked values, blank bars and no repainting.
import test from "node:test";
import assert from "node:assert/strict";
import * as fx from "../flow-extra.js";
import { resolveInputs } from "../index.js";
import { groupPriceRows } from "../../chart/footprint-grid.js";
import { synth } from "./synth.mjs";
import { assertShape } from "./shape-contract.mjs";

// The chart's own value-area rule comes with the live feed, which connects when it loads: give it a dead connection.
const { fetch, WebSocket, location, setTimeout } = globalThis;
Object.assign(globalThis, { location: { protocol: "http:", host: "chart.test" }, WebSocket: class {}, fetch: () => new Promise(() => {}), localStorage: { getItem: () => null },
  setTimeout: (fn, ms, ...args) => setTimeout(fn, ms, ...args).unref() });
const { valueArea } = await import("../../chart/orderflow.js");
Object.assign(globalThis, { fetch, WebSocket, location, setTimeout });

const T0 = Date.UTC(2026, 9, 19, 14, 0), MIN = 60000;
const bar = (i, o, h, l, c, bv, sv, extra = {}) => ({ t: T0 + i * MIN, o, h, l, c, v: bv + sv, bv, sv, n: 1, ...extra });
const run = (def, bars, inputs = {}, ctx = {}) => def.compute({ bars, tick: 1, symbol: "NQZ6", chartTf: 60, ...ctx, inputs: resolveInputs(def, inputs) });
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-9, `${what}: ${a} != ${b}`);
/** 20 quiet bars: delta alternates +10 / -10 and the range is always 10. */
const quiet = (n = 20) => Array.from({ length: n }, (_, i) => bar(i, 100, 105, 95, 100, i % 2 ? 45 : 55, i % 2 ? 55 : 45));

test("priorQuantile uses only earlier values, by nearest rank, and skips blanks", () => {
  const v = Float64Array.from([5, 1, NaN, 3, 9, 2]);
  // before index 3: {5,1}; index 4: last three {5,1,3}; index 5: {1,3,9}
  const out = fx.priorQuantile(v, 3, 0.5, 2);
  assert.deepEqual([...out].map((x) => (Number.isNaN(x) ? null : x)), [null, null, 1, 1, 3, 3]);
  assert.equal(fx.priorQuantile(v, 3, 0.9, 2)[5], 9);
});

test("recordedFlow leaves unrecorded bars blank and tells a gap from a bar without trades", () => {
  const f = fx.recordedFlow([bar(0, 1, 1, 1, 1, 7, 3), bar(1, 1, 1, 1, 1, 7, 3, { flowCoverage: "unavailable" }), bar(2, 1, 1, 1, 1, 0, 0)]);
  assert.deepEqual([f.delta[0], f.total[0], f.count, f.missing], [4, 10, 1, 1]);
  assert.ok(Number.isNaN(f.delta[1]) && Number.isNaN(f.delta[2]));
  assert.deepEqual([...f.gap], [0, 1, 0]);
});

test("closedBars counts the newest bar only once its end has passed", () => {
  const b = quiet(3), end = b[2].t + MIN;
  assert.equal(fx.closedBars(b, 60), 2);
  assert.equal(fx.closedBars(b, 60, end - 1), 2);
  assert.equal(fx.closedBars(b, 60, end), 3);
  assert.equal(fx.closedBars([], 60, end), 0);
});

test("absorption: heavy delta without progress, at the row that took it", () => {
  // Threshold 10 and usual range 10, so at most 1 point of progress counts as failing.
  const held = bar(20, 100, 104, 96, 99, 20, 80, { fp: [[96, 50, 5], [97, 30, 15]] }); // delta -60, fell 1
  const moved = bar(21, 100, 104, 96, 98, 20, 80); // fell 2
  const lifted = bar(22, 100, 104, 96, 100, 90, 10); // delta +80, went nowhere
  const bars = [...quiet(), held, moved, lifted, bar(23, 100, 101, 99, 100, 1, 1)];
  const { side } = fx.absorptionSides(bars, fx.recordedFlow(bars), { lookback: 100, percentile: 90, progress: 0.1 });
  assert.deepEqual([side[20], side[21], side[22]], [1, 0, -1]);
  const r = run(fx.absorption, bars);
  const at = r.shapes.filter((s) => s.i >= 20);
  assert.deepEqual(at.map((s) => [s.i, s.price, s.position]), [[20, 96, "below"], [22, 104, "above"]]);
  assert.match(at[0].tooltip, /Most selling at 96/);
});

/** Two swing highs at bars 25 and 32; the CVD between them changes by `change`. */
function twoHighs(change, extra = {}) {
  const bars = quiet(40).map((b) => ({ ...b, bv: 50, sv: 50 }));
  bars[20] = { ...bars[20], bv: 60, sv: 40 }; // so the usual |delta| is not taken from zeros alone
  bars[25].h = 110; bars[32].h = 112;
  bars[29] = { ...bars[29], bv: 50 + change / 2, sv: 50 - change / 2, ...extra };
  return bars;
}
test("CVD divergence: a higher high on lower delta, marked on the confirming bar", () => {
  const o = { left: 5, right: 3, span: 60, minShare: 1, lookback: 100 };
  const find = (bars, extra) => fx.cvdDivergences(bars, fx.recordedFlow(bars), { ...o, ...extra }, "NQZ6", 60);
  assert.deepEqual(find(twoHighs(-40)), [{ i: 35, from: 25, to: 32, dir: -1, hidden: false, change: -40 }]);
  assert.deepEqual(find(twoHighs(40)), [], "delta followed price");
  assert.deepEqual(find(twoHighs(-40), { span: 6 }), [], "swings too far apart");
  assert.deepEqual(find(twoHighs(-40, { flowCoverage: "unavailable" })), [], "unrecorded bar between the swings");
  // A lower second high on higher delta is a hidden bearish divergence, off by default.
  const lower = twoHighs(40); lower[32].h = 108;
  assert.deepEqual(find(lower), []);
  assert.deepEqual(find(lower, { hidden: true }).map((d) => [d.i, d.dir, d.hidden]), [[35, -1, true]]);
  // Mirrored: a lower low on higher delta is bullish.
  const lows = twoHighs(40); lows[25].h = lows[32].h = 105; lows[25].l = 90; lows[32].l = 88;
  assert.deepEqual(find(lows).map((d) => [d.i, d.dir]), [[35, 1]]);
});

test("delta bubbles: area follows delta over the threshold", () => {
  const bars = [...quiet(), bar(20, 100, 108, 98, 104, 70, 30), bar(21, 100, 104, 96, 100, 52, 48)];
  const r = run(fx.deltaBubbles, bars), s = r.shapes.find((x) => x.i === 20);
  assert.equal(s.price, 103);
  assert.equal(s.size, 36); // 18 px at the threshold (10); four times the delta doubles the diameter
  assert.equal(s.text, "+40");
  assert.ok(!r.shapes.some((x) => x.i === 21));
});

const values = (r, id) => r.plots.find((p) => p.id === id)?.values;

test("max delta: highest and lowest running delta come from trade order", () => {
  const bars = [bar(0, 1, 1, 1, 1, 9, 6), bar(1, 1, 1, 1, 1, 2, 8), bar(2, 1, 1, 1, 1, 5, 5)];
  const tape = (i, ...q) => q.map((v, k) => [bars[i].t + k, 1, Math.abs(v), Math.sign(v)]);
  // bar 0 runs +5 -1 +3; bar 1 runs -8 -6; bar 2 has only 4 of its 10 contracts in the tape
  const trades = [...tape(0, 5, -6, 4), ...tape(1, -8, 2), ...tape(2, 4)];
  const { high, low } = fx.deltaExtremes(bars, trades, fx.recordedFlow(bars), 60);
  assert.deepEqual([high[0], low[0], high[1], low[1]], [5, -1, 0, -8]);
  assert.ok(Number.isNaN(high[2]));
  const v = values(run(fx.maxDeltaMomentum, bars, { length: 2 }, { trades }), "momentum");
  assert.equal(v[1], -2); // (5 - 1 + 0 - 8) / 2
  assert.ok(Number.isNaN(v[0]) && Number.isNaN(v[2]));
});

test("imbalance stacks use the shared diagonal rule and need neighbouring rows", () => {
  // buy at a row against sell one row below, ratio 3, minimum 2; a missing row counts as 1
  const fp = [[10, 4, 0], [11, 3, 12], [12, 2, 9], [13, 1, 6], [15, 0, 5]];
  const { buy, sell } = fx.imbalanceStacks(fp, 1, 3, 2);
  assert.deepEqual(buy, { count: 3, low: 11, high: 13 }); // 12>=3*4, 9>=3*3, 6>=3*2; 15 stands alone after the hole at 14
  assert.equal(sell, null);
});

test("order flow signals: readings add up and opposite ones cancel", () => {
  const stacked = [[100, 1, 1], [101, 1, 20], [102, 1, 20], [103, 1, 20]];
  const surge = bar(20, 100, 106, 99, 105, 61, 4, { fp: stacked }); // delta +57 and price rose 5
  const lifted = bar(21, 105, 106, 99, 105, 61, 4, { fp: stacked }); // same flow, no progress: absorbed
  const bars = [...quiet(), surge, lifted, bar(22, 1, 1, 1, 1, 1, 1)];
  const inputs = resolveInputs(fx.flowSignals, {}), votes = fx.flowVotes(bars, { ...inputs, rowTicks: 1 }, { symbol: "NQZ6", chartTf: 60 });
  assert.deepEqual(votes[20].map((v) => v[0]), [1, 1]);
  assert.deepEqual(votes[21].map((v) => v[0]), [-1, 1]);
  const r = run(fx.flowSignals, bars, { rowTicks: 1 });
  assert.deepEqual(r.shapes.map((s) => [s.i, s.kind]), [[20, "triangle-up"]]);
  assert.match(r.shapes[0].tooltip, /Large delta \+57\n3 stacked buy imbalances/);
});

// 22:00 UTC is 18:00 in New York (summer time): the CME session opens here.
const OPEN = Date.UTC(2026, 9, 19, 22, 0);
const sessionBar = (i, fp, extra = {}) => {
  const sv = fp.reduce((a, x) => a + x[1], 0), bv = fp.reduce((a, x) => a + x[2], 0);
  return { t: OPEN + i * MIN, o: 100, h: 110, l: 90, c: 100, v: bv + sv, bv, sv, n: 1, fp, ...extra };
};
test("flow VWAP averages recorded prices by side and leaves gaps", () => {
  const bars = [
    sessionBar(0, [[100, 10, 0], [104, 0, 10]]),
    sessionBar(1, [[90, 5, 5]], { flowCoverage: "unavailable" }),
    sessionBar(2, [[106, 10, 0], [108, 0, 30]]),
    sessionBar(3, [[108, 0, 1]], { bv: 50 }), // rows hold 1 of 50 contracts
  ];
  const r = run(fx.flowVwap, bars), buy = values(r, "buy"), sell = values(r, "sell");
  assert.deepEqual([buy[0], sell[0], buy[2], sell[2]], [104, 100, 107, 103]); // (10*104+30*108)/40, (100+106)/2
  assert.ok(Number.isNaN(buy[1]) && Number.isNaN(buy[3]));
  assert.match(r.status, /Recorded trades only/);
  const late = run(fx.flowVwap, bars.slice(2));
  assert.equal(late.plots.length, 0);
  assert.equal(late.reason.kind, "history");
});

test("profile levels: previous session's value area, and closes that cross it", () => {
  const day = 24 * 60; // one bar opens each session; the second session starts a day later
  const first = [sessionBar(0, [[98, 5, 5], [99, 10, 10], [100, 30, 30], [101, 5, 5]]), sessionBar(1, [[102, 0, 10]])];
  // total 110, 70% = 77: POC 100 (60) + row 99 (20) = 80, so VAL 99, VAH 100
  const next = (i, o, c) => ({ ...sessionBar(day + i, [[100, 1, 1]]), o, c, h: 103, l: 95 });
  const bars = [...first, next(0, 102, 101), next(1, 101, 100), next(2, 100, 97), next(3, 97, 100), next(4, 100, 98)];
  const r = run(fx.profileLevelAlerts, bars, { rowTicks: 1, once: false });
  assert.deepEqual(["poc", "vah", "val"].map((id) => [values(r, id)[1], values(r, id)[2]]), [[NaN, 100], [NaN, 100], [NaN, 99]]);
  // the newest bar (6) is still open, so its fall through both levels is not reported yet
  assert.deepEqual(r.alerts.map((a) => [a.i, a.price, a.side]), [[3, 100, -1], [5, 100, 1], [3, 100, -1], [5, 100, 1], [4, 99, -1], [5, 99, 1]]);
  assert.deepEqual(run(fx.profileLevelAlerts, bars, { rowTicks: 1 }).alerts.map((a) => a.i), [3, 3, 4]);
  const holed = bars.map((b, i) => (i === 1 ? { ...b, flowCoverage: "unavailable" } : b));
  const blank = run(fx.profileLevelAlerts, holed, { rowTicks: 1 });
  assert.equal(blank.plots.length, 0);
  assert.equal(blank.reason.kind, "history");
  first[1].flowCoverage = "unavailable"; // the same bar objects lose their flow after the levels were read
  assert.equal(run(fx.profileLevelAlerts, bars, { rowTicks: 1 }).plots.length, 0);
  assert.deepEqual([fx.crossing(1, 2, 2), fx.crossing(2, 3, 2), fx.crossing(3, 1, 2)], [1, 0, -1]);
});

test("footprint alerts: stacks and rows heavier than earlier ones", () => {
  const even = quiet(20).map((b) => ({ ...b, fp: [[100, 50, 50]] }));
  const bars = [...even, bar(20, 100, 105, 95, 100, 61, 4, { fp: [[100, 1, 1], [101, 1, 20], [102, 1, 20], [103, 1, 20]] }), bar(21, 100, 105, 95, 100, 90, 60, { fp: [[99, 60, 90]] }), bar(22, 1, 1, 1, 1, 1, 1)];
  const r = run(fx.footprintAlerts, bars, { rowTicks: 1 });
  assert.deepEqual(r.alerts.map((a) => [a.i, a.kind, a.side, a.price]), [[20, "stacked-imbalance", 1, 102], [21, "heavy-price", 1, 99]]);
});

test("day type follows the rules, from the opening range outwards", () => {
  const day = (high, low, close, usual) => fx.classifyDay({ ibHigh: 110, ibLow: 100, high, low, close, usual })?.id;
  assert.equal(day(110, 100, 105), "inside");
  assert.equal(day(110, 100, 105, 12), "normal");
  assert.equal(day(110, 100, 105, 20), "nontrend"); // 10 < 0.6 * 20
  assert.equal(day(111, 100, 105, 12), "normal"); // 0.1 of the range is not a break
  assert.equal(day(114, 100, 113), "variation+");
  assert.equal(day(122, 100, 120), "trend+"); // 1.2x beyond and closing in the top quarter
  assert.equal(day(122, 100, 111), "variation+");
  assert.equal(day(110, 88, 90), "trend-");
  assert.equal(day(115, 95, 105), "neutral");
  assert.equal(day(115, 95, 114), "neutral-extreme+");
  assert.equal(fx.classifyDay({ ibHigh: 1, ibLow: 1, high: 2, low: 1, close: 2 }), null);
});

test("day type on bars: label on the first closed bar of each type, none before the opening range ends", () => {
  const mk = (i, h, l, c) => ({ t: OPEN + i * 30 * MIN, o: c, h, l, c, v: 1, bv: 1, sv: 0 });
  const bars = [mk(0, 110, 100, 105), mk(1, 108, 102, 104), mk(2, 109, 103, 105), mk(3, 115, 105, 114), mk(4, 124, 113, 123), mk(5, 124, 120, 121)];
  const r = run(fx.dayType, bars, { rthOnly: false }, { chartTf: 1800 });
  assert.deepEqual(r.shapes.map((s) => [s.i, s.text]), [[1, "Inside opening range"], [3, "Normal variation up"], [4, "Trend up"]]);
  assert.deepEqual([values(r, "high")[5], values(r, "low")[5]], [110, 100]);
  assert.equal(r.table.rows[0][1], "Trend up");
  assert.equal(run(fx.dayType, bars.slice(1), { rthOnly: false }, { chartTf: 1800 }).reason.kind, "history");
});

test("sliding profile: hand-worked window, gaps, and the chart's value-area rule", () => {
  const fps = [[[10, 5, 5]], [[11, 10, 10], [12, 1, 1]], [[12, 15, 15]], [[13, 2, 2]]];
  const bars = fps.map((fp, i) => sessionBar(i, fp));
  const f = fx.slidingLevels(bars, fx.recordedFlow(bars), 2, 1);
  // bars 1-2: row 11 = 20, row 12 = 32; 70% of 52 = 36.4 takes both. bars 2-3: 12 = 30 of 34 is enough alone
  assert.deepEqual([[...f.poc], [...f.val], [...f.vah]], [[NaN, 11, 12, 12], [NaN, 10, 11, 12], [NaN, 11, 12, 12]]);
  assert.deepEqual(f.rows, [[12, 30], [13, 4]]);
  bars[1] = { ...bars[1], flowCoverage: "unavailable" };
  assert.deepEqual([...fx.slidingLevels(bars, fx.recordedFlow(bars), 2, 1).poc], [NaN, NaN, NaN, 12]);
  // a bar in which nothing traded is not a gap for the window around it
  bars[1] = { ...bars[1], v: 0, bv: 0, sv: 0, fp: [] };
  assert.deepEqual([...fx.slidingLevels(bars, fx.recordedFlow(bars), 2, 1).poc], [NaN, NaN, 12, 12]);
});

// ------------------------------------------------------------------ rules every study follows

// Starts at a session open. The first part is moved a day back, so there is a previous session as well.
const market = synth(400, { seed: 7, start: OPEN });
/** The synthetic tape as footprint rows, so the footprint studies have something to read. */
function withFootprint({ bars, trades, tick }) {
  const out = bars.map((b) => ({ ...b, fpm: new Map() })), byTime = new Map(out.map((b) => [b.t, b.fpm]));
  for (const [t, price, size, side] of trades) {
    const m = byTime.get(Math.floor(t / MIN) * MIN), k = Math.round(price / tick), v = m.get(k) || [0, 0];
    v[side > 0 ? 1 : 0] += size; m.set(k, v);
  }
  return out.map(({ fpm, ...b }) => ({ ...b, fp: [...fpm].sort((x, y) => x[0] - y[0]).map(([k, v]) => [k, v[0], v[1]]) }));
}
for (let i = 0; i < 150; i++) market.bars[i].t -= 24 * 60 * MIN;
for (const t of market.trades) if (t[0] < OPEN + 150 * MIN) t[0] -= 24 * 60 * MIN;
for (let i = 150; i < 400; i++) market.bars[i].t -= 150 * MIN;
for (const t of market.trades) if (t[0] >= OPEN + 150 * MIN) t[0] -= 150 * MIN;
const full = withFootprint(market);
const loose = { percentile: 60, lookback: 40, left: 3, right: 2, minShare: 0, agree: 1, stack: 2, minimum: 1, ratio: 1.5, length: 20, rthOnly: false, rowTicks: 1 };
const ctxAt = (k) => ({ tick: market.tick, trades: market.trades.filter((t) => t[0] < full[k - 1].t + MIN) });

test("sliding profile matches the footprint's value area on every window", () => {
  const f = fx.slidingLevels(full, fx.recordedFlow(full), 20, 4);
  for (let i = 19; i < full.length; i += 7) {
    const va = valueArea(groupPriceRows(full.slice(i - 19, i + 1).flatMap((b) => b.fp), 4));
    assert.deepEqual([f.poc[i], f.val[i], f.vah[i]], [va.poc, va.val, va.vah], `bar ${i}`);
  }
});

test("sliding profile: live updates of one bar list give the same values as a fresh run", () => {
  const live = [], same = (a, b) => assert.deepEqual(a.plots.map((p) => [...p.values]), b.plots.map((p) => [...p.values]));
  for (let i = 0; i < 90; i++) {
    live.push({ ...full[i], fp: full[i].fp.slice(0, 3), bv: 1, sv: 1 }); // the bar as it opens...
    run(fx.slidingProfile, live, loose);
    live[i] = full[i]; // ...and as it closes
    if (i % 5 === 0) same(run(fx.slidingProfile, live, loose), run(fx.slidingProfile, full.slice(0, i + 1), loose));
  }
  live[40] = { ...live[40], fp: [[99000, 1e6, 1e6]], bv: 1e6, sv: 1e6 }; // an older bar is corrected
  same(run(fx.slidingProfile, live, loose), run(fx.slidingProfile, [...live], loose));
  live.splice(0, 10); // and older bars are dropped
  same(run(fx.slidingProfile, live, loose), run(fx.slidingProfile, [...live], loose));
});

for (const def of fx.flowExtraIndicators) {
  test(`${def.id}: feeding bars one at a time never changes a closed bar`, () => {
    const end = run(def, full, loose, ctxAt(400));
    const keyed = (r, before) => r.shapes.filter((s) => s.kind !== "rect" && s.i < before).map((s) => JSON.stringify(s));
    assert.ok(end.shapes.length + end.plots.length > 0, "the test data exercises it");
    for (let k = 1; k <= full.length; k++) {
      if (k > 60 && k < 390 && k % 3) continue;
      const part = run(def, full.slice(0, k), loose, ctxAt(k)), closed = k - 1;
      // Every mark on a closed bar is still there, unchanged, at the end...
      const final = new Set(keyed(end, closed));
      for (const s of keyed(part, closed)) assert.ok(final.has(s), `k=${k}: mark changed ${s}`);
      // ...and no mark was added to it later, apart from the line drawn back to a confirmed swing.
      const now = new Set(keyed(part, closed));
      for (const s of keyed(end, closed)) if (JSON.parse(s).kind !== "line") assert.ok(now.has(s), `k=${k}: mark appeared late ${s}`);
      for (const p of end.plots) {
        const q = part.plots.find((x) => x.id === p.id);
        for (let i = 0; i < closed; i++) if (q ? !Object.is(p.values[i], q.values[i]) : Number.isFinite(p.values[i])) assert.fail(`k=${k} ${p.id}[${i}]: ${q?.values[i]} then ${p.values[i]}`);
      }
      for (const a of part.alerts || []) assert.ok(end.alerts.some((x) => x.key === a.key), `k=${k}: alert withdrawn`);
    }
  });

  test(`${def.id}: shapes are placeable, inputs and empty data are safe`, () => {
    for (const s of run(def, full, loose, ctxAt(400)).shapes) assertShape(s, full);
    run(def, []); run(def, full.slice(0, 2));
    const names = def.inputs.map((i) => i.name);
    assert.equal(new Set(names).size, names.length);
    for (const i of def.inputs) if (i.type === "color[]") {
      assert.equal(i.labels.length, i.default.length);
      assert.ok(i.default.every((c) => c.startsWith("theme:")));
    }
  });

  if (def.id !== "daytype") test(`${def.id}: blank with a reason when no flow was recorded`, () => {
    const none = full.map((b) => ({ ...b, flowCoverage: "unavailable" }));
    const r = run(def, none, loose, { tick: market.tick, trades: [] });
    assert.equal(r.shapes.length, 0);
    assert.ok(r.plots.every((p) => !p.values.some(Number.isFinite)));
    assert.equal(r.reason.kind, "needs-trades");
    assert.ok(r.status);
  });
  if (def.id !== "daytype") test(`${def.id}: estimated sides are called estimates`, () => {
    assert.match(run(def, full.map((b) => ({ ...b, flowCoverage: "estimated" })), loose, ctxAt(400)).status, /estimate/);
  });
}
