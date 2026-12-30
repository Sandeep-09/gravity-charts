// Every registry entry: well-formed definition, runs on 2,000 synthetic bars, returns per-bar arrays.
import test from "node:test";
import assert from "node:assert/strict";
import { INDICATORS, defaultInputs } from "../index.js";
import { synth } from "./synth.mjs";

const { bars, trades, tick } = synth(2000);
const TYPES = new Set(["number", "boolean", "select", "color", "color[]", "source"]);

test("registry retains the original indicators and adds market profile / options studies", () => {
  const ids = Object.keys(INDICATORS);
  assert.equal(ids.length, 76);
  for (const id of ["sun", "sunmain", "sunguide", "cvd", "delta", "vwap", "bigtrades", "volumebubbles", "barstats", "ichimoku", "zigzag", "pivots", "cloud1020", "cloudv1", "cloudv2", "cloudt5"]) assert.ok(INDICATORS[id], id);
});

for (const [id, def] of Object.entries(INDICATORS)) {
  test(`${id}: definition`, () => {
    assert.equal(def.id, id);
    assert.ok(def.title && def.group);
    assert.ok(def.position === "overlay" || def.position === "pane");
    assert.ok(Array.isArray(def.needs) && def.needs[0] === "bars");
    const names = new Set();
    for (const i of def.inputs) {
      assert.ok(i.name && !names.has(i.name), `input name ${i.name}`);
      names.add(i.name);
      assert.ok(TYPES.has(i.type), `${i.name} type ${i.type}`);
      assert.ok(i.default !== undefined, `${i.name} default`);
      if (i.options) assert.ok(i.options.includes(i.default), `${i.name} default in options`);
    }
    assert.deepEqual(Object.keys(defaultInputs(id)), [...names]);
  });

  test(`${id}: runs on 2,000 bars and returns arrays of bars.length`, () => {
    const res = def.compute({ bars, inputs: {}, tick, trades, symbol: "NQZ6" });
    for (const k of ["plots", "fills", "levels", "shapes"]) assert.ok(Array.isArray(res[k]), k);
    const plotIds = new Set();
    for (const p of res.plots) {
      plotIds.add(p.id);
      assert.ok(p.values instanceof Float64Array, `${p.id} Float64Array`);
      assert.equal(p.values.length, bars.length, `${p.id} length`);
      if (!["previoussession", "footprintpoc", "imbalancecount", "orderbookdepth", "orderbookpressure"].includes(id)) assert.ok(p.values.some(Number.isFinite), `${p.id} has values`);
      if (p.colors) assert.equal(p.colors.length, bars.length, `${p.id} colors length`);
      for (const k of ["open", "high", "low", "close", "widths"]) if (p[k]) assert.equal(p[k].length, bars.length);
    }
    for (const f of res.fills) {
      for (const end of [f.from, f.to]) assert.ok(typeof end === "number" || plotIds.has(end), `fill end ${end}`);
      if (f.colors) assert.equal(f.colors.length, bars.length);
    }
    for (const s of res.shapes) {
      assert.ok(Number.isInteger(s.i) && s.i >= 0 && s.i < bars.length, `shape index ${s.i}`);
      assert.ok(Number.isFinite(s.price), "shape price");
      if (s.kind === "line") assert.ok(Number.isFinite(s.price2) && Number.isInteger(s.i2));
    }
    if (res.rows) for (const r of res.rows) assert.equal(r.values.length, bars.length);
    assert.ok(res.plots.length || res.shapes.length || res.rows?.length || res.profiles?.length || res.status, "draws something or explains missing source data");
  });

  test(`${id}: empty bars, missing trades and odd inputs do not throw`, () => {
    def.compute({ bars: [], inputs: {}, tick });
    def.compute({ bars: bars.slice(0, 3), inputs: {}, tick });
    const odd = {};
    for (const i of def.inputs) if (i.type === "number") odd[i.name] = i.max ?? 1e6;
    def.compute({ bars: bars.slice(0, 300), inputs: odd, tick });
  });
}
