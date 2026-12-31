// Budget: all indicators on 5,000 bars (and their 40,000-print tape), relative to a fixed reference workload
// timed in the same process. Both are measured in CPU time of this thread and interleaved, so a busy machine or a
// slow core moves them together and only slower indicator code moves the ratio.
import test from "node:test";
import assert from "node:assert/strict";
import { INDICATORS } from "../index.js";
import { synth } from "./synth.mjs";

// Measured 6.2-9.5x from an idle machine up to a load average of 80 on 8 cores.
const MAX_RATIO = 12;
const { bars, trades, tick } = synth(5000);
let sink = 0;

// The same kinds of work the indicators do: float passes, Map profiles, sorting and per-bar objects.
function reference() {
  for (let r = 0; r < 12; r++) {
    const out = new Float64Array(bars.length);
    let e = 0;
    for (let i = 0; i < bars.length; i++) { e += (bars[i].c - e) * 0.1; out[i] = e; }
    const byPrice = new Map();
    for (const t of trades) { const x = byPrice.get(t[1]); if (x) { x[0] += t[2]; x[1]++; } else byPrice.set(t[1], [t[2], 1]); }
    const rows = [...byPrice].map(([price, v]) => ({ price, v: v[0] })).sort((a, b) => a.v - b.v);
    const ranges = bars.map((b) => ({ h: b.h, l: b.l, r: b.h - b.l }));
    sink += out[9] + rows.length + ranges[5].r;
  }
}
const runAll = () => { for (const def of Object.values(INDICATORS)) def.compute({ bars, inputs: {}, tick, trades, symbol: "NQZ6" }); };

function cpuMs(fn) {
  const a = process.threadCpuUsage();
  fn();
  const b = process.threadCpuUsage();
  return (b.user + b.system - a.user - a.system) / 1000;
}
// Median of per-round ratios: each pair runs back to back, so one round on a throttled core cannot decide the result.
function ratio(work, rounds) {
  const own = [], ratios = [];
  reference(); runAll(); // JIT warm-up
  for (let k = 0; k < rounds; k++) {
    const before = cpuMs(reference), w = cpuMs(work), after = cpuMs(reference);
    own.push(w); ratios.push(w / ((before + after) / 2));
  }
  const median = (a) => a.sort((x, y) => x - y)[a.length >> 1];
  return { own: median(own), value: median(ratios) };
}

test(`all indicators on 5,000 bars cost less than ${MAX_RATIO}x the reference workload`, () => {
  const { own, value } = ratio(runAll, 5);
  console.log(`# all ${Object.keys(INDICATORS).length} indicators, 5000 bars: ${own.toFixed(1)} ms CPU, ${value.toFixed(2)}x the reference`);
  assert.ok(Number.isFinite(sink));
  assert.ok(value < MAX_RATIO, `ratio ${value.toFixed(2)}`);
});

test("the budget still fails on an artificial slowdown (every indicator run three times)", () => {
  const { value } = ratio(() => { runAll(); runAll(); runAll(); }, 3);
  console.log(`# three times the work: ${value.toFixed(2)}x the reference`);
  assert.ok(value >= MAX_RATIO, `slowdown not caught: ratio ${value.toFixed(2)}`);
});
