// Colour defaults follow the theme, every colour in a list has a name, and price-only data gets a reason.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { INDICATORS, defaultInputs } from "../index.js";
import { OF_INDICATORS } from "../../chart/of-indicators.js";
import { inkOn } from "../../chart/theme-roles.js";
import { charts } from "./output-digest.mjs";
import { THEME_ROLES, resolveInputColors } from "../../chart/theme-roles.js";
import { indicatorStatus } from "../../chart/indicator-status.js";
import { applyTheme } from "../../chart/theme.js";
import { fade } from "../tone.js";

const all = charts();
const role = (c) => c.startsWith("theme:") && THEME_ROLES.includes(c.slice(6).split("/")[0]);
const partsOf = (r) => [...r.plots, ...r.fills, ...r.levels, ...r.shapes];
const coloursOf = (r) => new Set(partsOf(r).flatMap((p) => [p.color, p.stroke, p.background, p.textColor, p.accent, ...(p.colors || []), ...(p.extColors || [])]).filter(Boolean));

test("every default colour is a theme role and every list entry has a name", () => {
  for (const def of Object.values(INDICATORS)) for (const i of def.inputs) {
    if (i.type !== "color" && i.type !== "color[]") continue;
    for (const c of [i.default].flat()) assert.ok(role(c), `${def.id}.${i.name} ${c}`);
    if (i.type !== "color[]" || i.default.length < 2) continue;
    assert.equal(i.labels?.length, i.default.length, `${def.id}.${i.name} labels`);
    assert.equal(new Set(i.labels).size, i.labels.length, `${def.id}.${i.name} repeats a label`);
  }
});

// These draw no lines or marks of their own colour: the chart draws them from the theme.
const DRAWN_BY_CHART = new Set(["gex", "absgex", "optionsoi", "dex", "tpo", "sessiontpo", "marketprofile",
  "volatilityContext", "volatilityRegime", "optionStance", "optionsDashboard"]); // text tiles
test("everything drawn in its own colour has a colour setting", () => {
  for (const def of Object.values(INDICATORS)) {
    if (DRAWN_BY_CHART.has(def.id)) continue;
    assert.ok(def.inputs.some((i) => i.type.startsWith("color")), def.id);
  }
});

test("no colour is left over from the other theme after a switch", (t) => {
  t.after(() => applyTheme("dark", null));
  const drawn = (theme, def) => {
    applyTheme(theme, null);
    const inputs = resolveInputColors(def, { ...defaultInputs(def.id), ...(def.id === "zigzag" ? { deviation: 0.05 } : {}) });
    return coloursOf(def.compute({ ...all.cme, inputs }));
  };
  const neutral = new Set(["rgba(0, 0, 0, 0)", "rgba(120, 123, 134, 0.7)"]); // invisible anchors; the shared overbought/oversold line
  for (const def of Object.values(INDICATORS)) {
    if (DRAWN_BY_CHART.has(def.id)) continue;
    const light = drawn("light", def);
    for (const c of drawn("dark", def)) assert.ok(c.startsWith("theme:") || neutral.has(c) || !light.has(c), `${def.id} ${c}`);
  }
});

test("fade works on roles and on real colours", () => {
  assert.equal(fade("theme:up", 40), "theme:up/40");
  assert.equal(fade("#102030", 40), "rgba(16, 32, 48, 0.4)");
});

const M = 60000;
const priceOnly = Array.from({ length: 80 }, (_, i) => ({ t: Date.UTC(2026, 9, 19, 3, 45) + i * M, o: 100 + i, h: 102 + i, l: 99 + i, c: 101 + i, v: 0, bv: 0, sv: 0 }));
const facts = { tf: 60, bars: 80, hasVolume: true, hasFootprint: () => true };
test("price-only candles give a reason instead of a line of zeros", () => {
  const ids = { volume: "unavailable", obv: "unavailable", adl: "unavailable", cmf: "unavailable", mfi: "unavailable", volratio: "unavailable", vwap: "unavailable", vwma: "unavailable",
    barstats: "unavailable", cvd: "needs-trades", delta: "needs-trades", deltapercent: "needs-trades", sessiondelta: "needs-trades", cvddominance: "needs-trades", mt_all: "needs-trades", mt_kar: "needs-trades" };
  for (const [id, kind] of Object.entries(ids)) {
    const def = INDICATORS[id], result = def.compute({ bars: priceOnly, inputs: {}, tick: 0.05, symbol: "NIFTY", chartTf: 60 });
    const status = indicatorStatus({ def, result, visible: true, inputs: defaultInputs(id) }, facts);
    assert.equal(status?.kind, kind, id);
    assert.ok(status.blocking, id);
  }
});
test("Bar Statistics still shows a row that needs prices only", () => {
  const r = INDICATORS.barstats.compute({ bars: priceOnly, inputs: { show_range: true }, tick: 0.05, symbol: "NIFTY", chartTf: 60 });
  const row = (id) => r.rows.find((x) => x.id === id).values;
  assert.ok(Math.abs(row("range")[0] - 3 / 101) < 1e-12);
  for (const id of ["volume", "delta", "cvd"]) assert.ok(row(id).every(Number.isNaN), id);
});
test("one candle with volume is enough: the zeros around it are real", () => {
  const bars = priceOnly.map((b, i) => (i === 40 ? { ...b, v: 7, bv: 5, sv: 2 } : b));
  const run = (id) => INDICATORS[id].compute({ bars, inputs: {}, tick: 0.05, symbol: "NIFTY", chartTf: 60 }).plots[0].values;
  assert.deepEqual([...run("volume").slice(39, 42)], [0, 7, 0]);
  assert.deepEqual([...run("delta").slice(39, 42)], [0, 3, 0]);
});
test("the volume row keeps its heat colour until the user picks one", () => {
  const def = INDICATORS.barstats;
  const colour = (inputs) => def.compute({ ...all.cme, inputs: resolveInputColors(def, { ...defaultInputs("barstats"), ...inputs }) }).rows.find((x) => x.id === "volume").color;
  assert.equal(colour({}), undefined);
  assert.equal(colour({ vol_color: "#7d8aa0" }), "#7d8aa0");
});

test("no indicator file names a fixed colour", () => {
  const dir = new URL("../", import.meta.url), files = readdirSync(dir).filter((f) => f.endsWith(".js")).map((f) => new URL(f, dir));
  files.push(new URL("../../chart/of-indicators.js", import.meta.url), new URL("../../chart/market-profile-renderer.js", import.meta.url));
  for (const f of files) {
    const code = readFileSync(f, "utf8").replace(/^\s*(\/\/|\*).*$/gm, "");
    assert.deepEqual(code.match(/["'`]#[0-9a-f]{6}["'`]|["'`]rgba?\(\s*\d/gi), null, f.pathname.split("/").at(-1));
  }
});

test("the web app's own order-flow indicators draw in theme roles", () => {
  const trades = all.cme.bars.slice(-5).map((b) => [b.t, b.c, 50, 1]);
  for (const def of Object.values(OF_INDICATORS)) {
    const r = def.compute({ ...all.cme, trades, inputs: { smooth: 3, min: 20 } });
    const colours = coloursOf({ fills: [], levels: [], shapes: [], ...r });
    assert.ok(colours.size, def.id);
    for (const c of colours) assert.ok(role(c), `${def.id} ${c}`);
  }
});

test("saved Initial Balance and Previous Session studies without colours still draw", () => {
  for (const id of ["initialbalance", "previoussession"]) {
    const r = INDICATORS[id].compute({ ...all.cme, inputs: { minutes: 60, extensions: true } });
    assert.ok(r.plots.length);
    for (const p of r.plots) assert.ok(role(p.color), `${id} ${p.color}`);
  }
});

test("text on a filled tag is readable in every theme", (t) => {
  t.after(() => applyTheme("dark", null));
  for (const id of ["dark", "light", "deep-harbor", "obsidian-contrast", "clear-horizon"]) {
    applyTheme(id, null);
    assert.equal(inkOn("#ffffff"), "#121214");
    assert.equal(inkOn("#102030"), "#ffffff");
  }
});
