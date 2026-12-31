import test from "node:test";
import assert from "node:assert/strict";
import { INDICATORS } from "../index.js";
import { mapObservations } from "../parity-ext.js";

const M = 60000;
const t0 = Date.UTC(2026, 10, 2, 14, 30);
const run = (id, ctx) => INDICATORS[id].compute({ tick: 0.25, symbol: "NQZ6", inputs: {}, ...ctx });
const bar = (t, c = 100) => ({ t, o: c, h: c + 0.5, l: c - 0.5, c, v: 10, bv: 5, sv: 5, n: 1 });

test("observations map onto bars as a step series", () => {
  const bars = [bar(t0), bar(t0 + M), bar(t0 + 2 * M)];
  const v = mapObservations(bars, [[t0 - 1000, 10], [t0 + M + 10, 20]]);
  assert.deepEqual([...v], [10, 10, 20]);
  assert.ok([...mapObservations(bars, [])].every(Number.isNaN));
  assert.deepEqual([...mapObservations(bars, [[t0 + M, null], [t0, 4]])], [4, NaN, NaN]);
});

test("Volatility Index uses VXN for NQ and maps the daily close", () => {
  const bars = [bar(t0), bar(t0 + M)];
  const ext = { volindex: { status: "ready", series: "VXN", points: [[t0 - 1000, 20], [t0 + 1000, 22]] } };
  const r = run("volindex", { bars, ext });
  assert.equal(r.plots[0].title, "VXN");
  assert.equal(r.plots[0].values[0], 20);
  assert.equal(r.plots[0].values[1], 22);
  assert.match(r.status, /Cboe VXN/);
  const gc = run("volindex", { bars, symbol: "GCZ6", ext: { ...ext, volindex: { ...ext.volindex, series: "GVZ" } } });
  assert.equal(gc.plots[0].title, "GVZ");
  const none = run("volindex", { bars });
  assert.match(none.status, /unavailable|unsupported/);
  const stock = run("volindex", { bars, symbol: "EQ:SBIN" });
  assert.match(stock.status, /unsupported/);
});

test("CFTC COT plots both nets and open interest, limited by weeks", () => {
  const bars = [bar(t0), bar(t0 + M)];
  const ext = { cot: { status: "ready", points: [[t0 - 7 * 86400000, 100, -50, 1000], [t0 - 1000, 120, -60, 1100]] } };
  const r = run("cot", { bars, ext });
  assert.deepEqual(r.plots.map(p => p.id), ["noncomm", "comm", "oi"]);
  assert.equal(r.plots[0].values[1], 120);
  assert.equal(r.plots[1].values[1], -60);
  assert.equal(r.plots[2].values[1], 1100);
  assert.match(r.status, /CFTC legacy futures-only/);
  const onlyOi = run("cot", { bars, ext, inputs: { showNonComm: false, showComm: false } });
  assert.deepEqual(onlyOi.plots.map(p => p.id), ["oi"]);
});

test("Open Interest uses the weekly CFTC total, labelled with its as-of date", () => {
  const week = 7 * 86400000, asOf = Date.UTC(2026, 9, 27);
  const bars = [bar(asOf - 1), bar(asOf), bar(t0)];
  const ext = { cot: { status: "ready", points: [[asOf - week, 100, -50, 1000], [asOf, 120, -60, 1100]] } };
  const r = run("openinterest", { bars, ext });
  assert.deepEqual(r.plots.map(p => [p.id, p.title, p.type]), [["oi", "Open interest (weekly CFTC)", "step"]]);
  assert.deepEqual([...r.plots[0].values], [1000, 1100, 1100]);
  assert.equal(r.status, "Weekly CFTC open interest · as of 2026-10-27");
});

test("Open Interest skips reports without a total and never dates itself from them", () => {
  const ext = { cot: { status: "ready", points: [[Date.UTC(2026, 9, 20), 1, 1, 900], [Date.UTC(2026, 9, 27), 1, 1, null]] } };
  const r = run("openinterest", { bars: [bar(t0)], ext });
  assert.deepEqual([...r.plots[0].values], [900]);
  assert.match(r.status, /as of 2026-10-20$/);
});

test("Open Interest draws nothing while loading, failed or unsupported", () => {
  for (const [cot, status] of [
    [{ status: "loading" }, "Loading weekly CFTC open interest"],
    [{ status: "unavailable" }, "Weekly CFTC open interest unavailable"],
    [{ status: "ready", points: [[t0 - 1, 1, 1, null]] }, "Weekly CFTC open interest unavailable"],
  ]) {
    const r = run("openinterest", { bars: [bar(t0)], ext: { cot } });
    assert.equal(r.status, status); assert.equal(r.plots.length, 0);
  }
});

test("Open Interest reads the shared CFTC request and explains unsupported symbols", async () => {
  const { attachLiveSources, resetLiveData } = await import("../parity-live.js");
  const urls = [];
  attachLiveSources({ get: (key, url) => { urls.push(url); return { status: "ready", value: { status: "unsupported" } }; } });
  try {
    const r = run("openinterest", { bars: [bar(t0)], symbol: "EQ:SBIN" });
    assert.equal(r.status, "Open interest unavailable for this symbol"); assert.equal(r.plots.length, 0);
    assert.ok(urls.length && urls.every(u => u.startsWith("/api/ext/cot?")));
  } finally { resetLiveData(); }
});

test("Economic Series maps levels and computes changes", () => {
  const bars = [bar(t0), bar(t0 + M)];
  const ext = { fred: { DGS10: { status: "ready", points: [[t0 - 1000, 4], [t0 + 1000, 5]] } } };
  const level = run("economic", { bars, ext });
  assert.deepEqual([...level.plots[0].values], [4, 5]);
  const change = run("economic", { bars, ext, inputs: { mode: "Change" } });
  assert.deepEqual([...change.plots[0].values], [NaN, 1]);
  const pct = run("economic", { bars, ext, inputs: { mode: "Percent change" } });
  assert.deepEqual([...pct.plots[0].values], [NaN, 25]);
  const none = run("economic", { bars });
  assert.match(none.status, /unavailable/);
});

test('failed source refresh does not display a stale cached observation as ready', async () => {
  const { attachLiveSources, resetLiveData } = await import('../parity-live.js');
  attachLiveSources({ get: () => ({ status: 'unavailable', value: { status: 'ready', points: [[t0 - 1, 20]] } }) });
  try {
    const result = run('volindex', { bars: [bar(t0)] });
    assert.equal(result.plots.length, 0);
    assert.match(result.status, /unavailable/);
  } finally { resetLiveData(); }
});
