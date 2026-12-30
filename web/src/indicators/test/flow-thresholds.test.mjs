import test from "node:test";
import assert from "node:assert/strict";
import { INDICATORS, defaultInputs } from "../index.js";
import { autoVolumeFloors } from "../trades.js";

const M = 60000;
const run = (id, ctx) => INDICATORS[id].compute({ tick: 0.25, symbol: "NQZ6", ...ctx });
/** Bars with a repeatable volume pattern; `spikes` maps bar index to volume. */
function tape(n, base, spikes = {}) {
  return Array.from({ length: n }, (_, i) => {
    const v = spikes[i] ?? Math.round(base * (0.8 + 0.4 * ((i * 7919) % 101) / 100));
    return { t: i * M, o: 100, h: 101, l: 99, c: 100, v, bv: v, sv: 0, n: 1, fp: [[400, 0, v]] };
  });
}
const absolute = (bars, inputs = {}, extra = {}) => run("volumebubbles", { bars, trades: [], inputs: { use_absolute: true, ...inputs }, ...extra });

test("Volume Bubbles: automatic absolute floors mark real spikes at NQ, GC, NIFTY and stock volumes", () => {
  for (const base of [40, 300, 1500, 250000]) {
    const s = absolute(tape(300, base, { 250: base * 6 })).shapes;
    assert.deepEqual(s.map((x) => [x.i, x.tier]), [[250, 3]], `base ${base}`);
  }
});

test("Volume Bubbles: a closed bar keeps its tier when newer bars arrive", () => {
  const bars = tape(600, 500, { 100: 1200, 250: 3000, 400: 9000, 500: 900 });
  const all = absolute(bars).shapes;
  assert.ok(all.length >= 3);
  for (const n of [101, 260, 401, 599]) assert.deepEqual(absolute(bars.slice(0, n)).shapes, all.filter((s) => s.i < n));
});

test("Volume Bubbles: saved floors are used exactly, including the old defaults and zero", () => {
  const bars = tape(300, 300, { 250: 6000, 260: 1800 });
  const saved = { ...defaultInputs("volumebubbles"), use_absolute: true, a1: 5, a2: 20, a3: 50 };
  assert.deepEqual(absolute(bars, saved).shapes.map((x) => [x.i, x.tier]), [[250, 1]]);
  assert.equal(absolute(bars, { a1: 0, a2: 1000, a3: 1000 }).shapes.length, 300);
  // one manual floor does not disturb the automatic ones
  assert.equal(absolute(bars, { a3: 1000 }).shapes.find((x) => x.i === 250).tier, 2);
});

test("autoVolumeFloors: ascending, waits for 20 bars, ignores gaps and never drops to zero", () => {
  const f = autoVolumeFloors(Float64Array.from([...Array(20).fill(100), 100, NaN, 100]));
  assert.ok(Number.isNaN(f[0][19]) && Number.isFinite(f[0][20]) && Number.isFinite(f[0][22]));
  for (let i = 20; i < 23; i++) assert.ok(f[0][i] > 100 && f[0][i] <= f[1][i] && f[1][i] <= f[2][i]);
  assert.ok(autoVolumeFloors(new Float64Array(40))[0][39] >= 1);
  assert.equal(autoVolumeFloors(new Float64Array(0))[0].length, 0);
});

test("Volume Bubbles: price-only and empty data draw nothing and claim no side", () => {
  const index = Array.from({ length: 60 }, (_, i) => ({ t: i * M, o: 1, h: 1, l: 1, c: 1, v: null, bv: null, sv: null, n: 0, fp: [], flowCoverage: "unavailable" }));
  for (const use_absolute of [true, false]) {
    const r = run("volumebubbles", { bars: index, inputs: { use_absolute } });
    assert.equal(r.shapes.length, 0);
    const row = Object.fromEntries(r.table.rows);
    assert.equal(row["Bar Side"], "no flow");
    assert.doesNotMatch(JSON.stringify(r.table.rows), /NaN/);
    assert.equal(run("volumebubbles", { bars: [], inputs: { use_absolute } }).shapes.length, 0);
  }
});

test("Volume Bubbles: a bar cut by the start of the tape uses its complete footprint", () => {
  const bars = tape(60, 100, { 59: 4000 });
  const s = run("volumebubbles", { bars, trades: [[59 * M + 50000, 100, 30, -1, 0, 0]] }).shapes;
  assert.deepEqual(s.map((x) => [x.i, x.qty, x.side]), [[59, 4000, 1]]);
});

test("Big Trades: labels describe same-price fills, saved values keep working", () => {
  const def = INDICATORS.bigtrades;
  const combine = def.inputs.find((i) => i.name === "combine");
  assert.ok(combine.options.includes("One order + icebergs"), "stored value is unchanged");
  const shown = [def.description, ...def.inputs.flatMap((i) => [i.label, ...(i.options || []).map((o) => i.optionLabels?.[o] ?? o)])];
  assert.doesNotMatch(shown.join("|").replace(/not proof of an iceberg/i, ""), /iceberg/i);
  for (const key of Object.keys(combine.optionLabels)) assert.ok(combine.options.includes(key));
  const bars = tape(2, 10);
  const trades = [[10, 100, 10, 1, 1, 0], [60, 100, 10, 1, 2, 0]];
  const sizes = (inputs) => run("bigtrades", { bars, trades, inputs }).shapes.map((s) => s.qty);
  assert.deepEqual(sizes({ combine: "One order + icebergs", iceberg_ms: 100 }), [20]);
  assert.deepEqual(sizes({ combine: "One order + icebergs", iceberg_ms: 10 }), [10, 10]);
  assert.deepEqual(sizes({}), [20]);
});

test("Bar Statistics: POC is empty where the footprint is hidden", () => {
  const b = { t: 0, o: 100, h: 100, l: 100, c: 100, v: 5, bv: 5, sv: 0, n: 1 };
  const bars = [{ ...b, fp: [[400, 0, 5]] }, { ...b, t: M, fp: [[400, 0, 5]], flowCoverage: "unavailable" }, { ...b, t: 2 * M, fp: [[400, 0, 0]] }];
  const poc = run("barstats", { bars, inputs: { show_poc: true } }).rows.find((r) => r.id === "poc").values;
  assert.deepEqual([...poc].map((v) => (Number.isNaN(v) ? null : v)), [100, null, null]);
});
