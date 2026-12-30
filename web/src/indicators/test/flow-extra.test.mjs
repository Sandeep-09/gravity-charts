// Order-flow studies of flow-extra.js: hand-worked values, blank bars and no repainting.
import test from "node:test";
import assert from "node:assert/strict";
import * as fx from "../flow-extra.js";
import { resolveInputs } from "../index.js";
import { synth } from "./synth.mjs";
import { assertShape } from "./shape-contract.mjs";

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

// ------------------------------------------------------------------ rules every study follows

const market = synth(400, { seed: 7 });
/** The synthetic tape as footprint rows, so the footprint studies have something to read. */
export function withFootprint({ bars, trades, tick }) {
  const out = bars.map((b) => ({ ...b, fpm: new Map() }));
  for (const [t, price, size, side] of trades) {
    const m = out[Math.floor((t - out[0].t) / MIN)].fpm, k = Math.round(price / tick), v = m.get(k) || [0, 0];
    v[side > 0 ? 1 : 0] += size; m.set(k, v);
  }
  return out.map(({ fpm, ...b }) => ({ ...b, fp: [...fpm].sort((x, y) => x[0] - y[0]).map(([k, v]) => [k, v[0], v[1]]) }));
}
const full = withFootprint(market);
const loose = { percentile: 60, lookback: 40, left: 3, right: 2, minShare: 0, agree: 1, stack: 2, minimum: 1, ratio: 1.5, length: 20 };
const ctxAt = (k) => ({ tick: market.tick, trades: market.trades.filter((t) => t[0] < full[0].t + k * MIN) });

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
