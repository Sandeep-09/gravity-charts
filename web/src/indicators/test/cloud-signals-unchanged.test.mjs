// CLOUD V 1.0, V 2.0 and T5 share cloud1020Series. Their VWAP filters treat a missing VWAP as "no
// filter", so blank values would let extra signals through. The expected output below was recorded
// before the overlay learned to blank its VWAP; it must not move.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { INDICATORS } from "../index.js";
import { scanCloudV1 } from "../cloud-v1.js";
import { scanCloudV2 } from "../cloud-v2.js";
import { cloud1020Series } from "../cloud-1020.js";
import { vwapSeries } from "../orderflow.js";
import { source } from "../lib/math.js";
import { synth } from "./synth.mjs";

// 500 one-minute bars from 09:00 New York: the session's 18:00 open is never loaded.
const { bars, tick } = synth(500), symbol = "NQZ6";
const open = { useHtfTrend: false, requireOfTrigger: false, useMinAtr: false, deadZoneMode: "Off", onlyTightOrHammer: false };
const cases = {
  v1: ["cloudv1", {}],
  v2: ["cloudv2", { ...open, useVwapFilter: true }],
  v2AllSetups: ["cloudv2", { ...open, useVwapFilter: true, enableTrap: true, enableCluster: true, enablePullback: true, enableFade: true }],
  t5: ["cloudt5", { ...open, cvdMode: "Off", useVwapFilter: true }],
};
const output = ([id, inputs]) => INDICATORS[id].compute({ bars, inputs, tick, symbol, chartTf: 60 });
const marks = r => r.shapes.filter(s => s.kind.startsWith("triangle")).map(s => (s.kind === "triangle-up" ? "+" : "-") + s.i).join(" ");
// Colours are left out: they follow the theme. output-unchanged.test.mjs checks those.
const COLORS = new Set(["color", "colors", "stroke", "background", "textColor", "accent"]);
const digest = r => createHash("sha256").update(JSON.stringify(r, (k, v) => COLORS.has(k) ? undefined : ArrayBuffer.isView(v) ? Array.from(v, String) : v)).digest("hex").slice(0, 16);
const recorded = {
  v1: ["+62 +72 +85 +94 +102 +153 +165 +207 -275 -283 -294 -302 -313 -364 -377 +410 +429 +471 +487 +495", "7e4dd9528ec6e33a"],
  v2: ["+74 +84 +93 +100 +105 +110 +164 +223 +231 -313 -364 +408 +467 +493", "e2102a37ff8c99f4"],
  v2AllSetups: ["+62 +66 +72 +74 +84 +85 +93 +94 +100 +105 +106 +110 +153 +158 +164 +165 +170 +207 +223 +231 -275 -282 -286 -294 -301 -306 -313 -364 -377 +408 +410 +429 +467 +471 +487 +493 +495", "56955a4b563aa0ca"],
  t5: ["+62 +85 +94 +106 +165 -282 -301 -313 -364 +410 +487", "f8de4f4d8d04cb4e"],
};

for (const [name, spec] of Object.entries(cases)) {
  test(`${name}: signals and full output on a mid-session chart are what they were`, () => {
    const r = output(spec), [signals, hash] = recorded[name];
    assert.equal(marks(r), signals);
    assert.equal(digest(r), hash, "prices, stops, tooltips and plots too");
    const unfiltered = marks(output([spec[0], { ...spec[1], useVwapFilter: false }]));
    assert.notEqual(unfiltered, signals, "the fixture does depend on the VWAP filter");
  });
}

test("the scanners keep the VWAP measured from the first loaded bar; only the overlay asks for the loaded one", () => {
  const legacy = [...vwapSeries(bars, source(bars, "hlc3"), "session", symbol).vwap];
  assert.ok(legacy.every(Number.isFinite));
  assert.deepEqual([...cloud1020Series(bars, {}, symbol).vwap.vwap], legacy);
  assert.deepEqual([...scanCloudV1(bars, {}, tick, symbol).series.vwap.vwap], legacy);
  assert.deepEqual([...scanCloudV2(bars, {}, { tick, symbol, chartTf: 60 }).series.vwap.vwap], legacy);
  assert.ok(cloud1020Series(bars, {}, symbol, { loadedVwap: true, chartTf: 60 }).vwap.vwap.every(Number.isNaN));
});
