// Hand-built scenarios for the order-flow and structure indicators.
import test from "node:test";
import assert from "node:assert/strict";
import { INDICATORS } from "../index.js";

const M = 60000;
const run = (id, ctx) => INDICATORS[id].compute({ tick: 0.25, symbol: "NQZ6", inputs: {}, ...ctx });
const bar = (t, c, v = 10, bv = 5, sv = 5, extra = {}) => ({ t, o: c, h: c, l: c, c, v, bv, sv, n: 1, ...extra });

test("CVD resets at the 18:00 ET session open; candles step from the previous close", () => {
  const open = Date.UTC(2026, 9, 20, 22, 0); // Tue 20 Oct 18:00 EDT
  const bars = [bar(open - 2 * M, 100, 10, 8, 2), bar(open - M, 100, 10, 1, 9), bar(open, 100, 10, 7, 3), bar(open + M, 100, 10, 6, 4)];
  const p = run("cvd", { bars }).plots[0];
  assert.deepEqual([...p.close], [NaN, NaN, 4, 6], "the first session's open is not loaded");
  assert.deepEqual([...p.open], [NaN, NaN, 0, 4]);
  assert.deepEqual([...p.low], [NaN, NaN, 0, 4]);
  const cont = run("cvd", { bars, inputs: { anchor: "Continuous", style: "Line" } }).plots[0];
  assert.equal(cont.type, "line");
  assert.deepEqual([...cont.values], [6, -2, 2, 4]);
});

test("Volume Delta is bv - sv per bar, coloured by sign", () => {
  const bars = [bar(0, 1, 10, 8, 2), bar(M, 1, 10, 3, 7)];
  const p = run("delta", { bars }).plots[0];
  assert.deepEqual([...p.values], [6, -4]);
  assert.deepEqual(p.colors, ["theme:up", "theme:down"]);
});

test("VWAP: session anchored, volume-weighted standard deviation bands", () => {
  const open = Date.UTC(2026, 9, 20, 22, 0);
  const b = (t, price, v) => ({ t, o: price, h: price, l: price, c: price, v, bv: v, sv: 0, n: 1 });
  const bars = [b(open - M, 50, 5), b(open, 100, 1), b(open + M, 110, 3)];
  const r = run("vwap", { bars });
  const v = r.plots.find((p) => p.id === "vwap");
  assert.deepEqual([...v.values], [NaN, 100, 107.5]); // no open loaded for the first bar; (100*1 + 110*3) / 4
  assert.deepEqual(v.breaks, [1]);
  const up = r.plots.find((p) => p.id === "upper1").values;
  // variance = (100^2 + 3*110^2)/4 - 107.5^2 = 18.75
  assert.ok(Math.abs(up[2] - (107.5 + Math.sqrt(18.75))) < 1e-9);
});

test("Big Trades: MotiveWave merge, one bubble per kept trade sized by volume, biggest first", () => {
  const bars = [bar(0, 100), bar(M, 100)];
  const trades = [
    [1000, 100, 6, 1, 7, 0], [1000, 100.25, 6, 1, 7, 0], // one order: 12 lots at 100.125
    [2000, 99.75, 40, -1, 8, 0], // a sell of 40
    [3000, 100, 3, 1, 9, 0], // below min size
    [M + 10, 101, 10, 1, 10, 0], [M + 50, 101, 10, 1, 11, 0], // same side+price within 100 ms: 20
  ];
  const s = run("bigtrades", { bars, trades }).shapes;
  assert.deepEqual(s.map((x) => [x.i, x.qty, x.side, x.price]), [[0, 40, -1, 99.75], [0, 12, 1, 100.125], [1, 20, 1, 101]]);
  // d = round(clamp(11k * sqrt(q / min), 11k, min(64, 50k))), k = 1 at bubble size 5
  assert.deepEqual(s.map((x) => x.size), [22, 12, 16]);
  assert.equal(s[0].text, "40"); // the candle's biggest bubble, 22 px across: labelled
  assert.equal(s[1].text, "");
  assert.equal(s[0].tooltip, "Sell 40 at 99.75");
  assert.equal(s[2].tooltip, "Buy 20 at 101.00 · 2 fills");
  const off = run("bigtrades", { bars, trades, inputs: { combine: "Off" } }).shapes;
  assert.deepEqual(off.map((x) => x.qty), [40, 10, 10]);
  assert.equal(run("bigtrades", { bars, trades, inputs: { max_per_bar: 1 } }).shapes.length, 2);
});

test("Volume Bubbles: a z-score spike bar gets bubbles at its heaviest buckets", () => {
  const bars = [];
  const trades = [];
  for (let i = 0; i < 60; i++) {
    const v = i === 59 ? 1000 : 10;
    bars.push(bar(i * M, 100, v, v / 2, v / 2));
    if (i === 59) {
      trades.push([i * M + 1, 100, 600, 1, 1, 0]); // bucket of ticks 400..404
      trades.push([i * M + 2, 102, 400, -1, 2, 0]); // bucket of ticks 405..409, 67% of POC
    } else trades.push([i * M + 1, 100, 10, 1, 1, 0]);
  }
  const r = run("volumebubbles", { bars, trades });
  assert.equal(r.shapes.length, 2);
  assert.ok(r.shapes.every((s) => s.i === 59 && s.tier === 3));
  assert.deepEqual(r.shapes.map((s) => [s.price, s.side, s.text]), [[100.5, 1, "600"], [101.75, -1, "400"]]);
  assert.equal(r.table.rows[3][1], "tier 3");
  assert.equal(run("volumebubbles", { bars, trades, inputs: { bucket_share: 0.7 } }).shapes.length, 1);
});

test("Bar Statistics rows", () => {
  const open = Date.UTC(2026, 9, 20, 22, 0); // 18:00 New York
  const bars = [bar(open, 100, 10, 8, 2), bar(open + M, 100, 20, 5, 15, { fp: [[400, 10, 2], [401, 1, 7]] })];
  const r = run("barstats", { bars, inputs: { show_poc: true, show_buy_pct: true } });
  const row = (id) => [...r.rows.find((x) => x.id === id).values];
  assert.deepEqual(r.rows.map((x) => x.id), ["volume", "delta", "delta_pct", "cvd", "buy_pct", "poc"]);
  assert.deepEqual(row("delta"), [6, -10]);
  assert.deepEqual(row("delta_pct"), [0.6, -0.5]);
  assert.deepEqual(row("cvd"), [6, -4]);
  assert.deepEqual(row("buy_pct"), [0.8, 0.25]);
  assert.ok(Number.isNaN(row("poc")[0]));
  assert.equal(row("poc")[1], 100);
});

test("Zig Zag: confirmed legs, labels and a projected dashed reversal", () => {
  const path = [100, 105, 110, 115, 120, 115, 110, 105, 100, 95, 90, 95, 100, 105, 110, 115, 120, 125, 130, 125, 120, 115, 110, 105, 100];
  const bars = path.map((p, i) => bar(i * M, p, 1, 1, 0));
  const s = run("zigzag", { bars, inputs: { depth: 4 } }).shapes;
  const lines = s.filter((x) => x.kind === "line").map((x) => [x.i, x.price, x.i2, x.price2, x.dash]);
  assert.deepEqual(lines, [[4, 120, 10, 90, false], [10, 90, 18, 130, false], [18, 130, 24, 100, true]]);
  const labels = s.filter((x) => x.kind === "label");
  assert.deepEqual(labels.map((x) => x.text), ["120.00", "90.00 (-30.00)  6.00", "130.00 (+40.00)  8.00", "100.00 (-30.00)  6.00"]);
  assert.deepEqual(labels.map((x) => x.position), ["above", "below", "above", "below"]);
});

test("Pivot Points: Traditional ladder of the previous session", () => {
  const s1 = Date.UTC(2026, 9, 19, 22, 0); // Mon 19 Oct 18:00 EDT opens Tuesday's session
  const s2 = Date.UTC(2026, 9, 20, 22, 0);
  const b = (t, o, h, l, c) => ({ t, o, h, l, c, v: 1, bv: 1, sv: 0, n: 1 });
  const bars = [b(s1, 100, 110, 95, 105), b(s1 + 3600000, 105, 112, 90, 108), b(s2, 108, 109, 107, 108), b(s2 + 3600000, 108, 108, 108, 108)];
  const r = run("pivots", { bars, inputs: { pivotTimeframe: "Daily" } });
  const lines = r.shapes.filter((x) => x.kind === "line");
  const P = (112 + 90 + 108) / 3;
  const at = (name) => r.shapes.find((x) => x.kind === "label" && x.text.startsWith(name + " "));
  assert.ok(Math.abs(lines[0].price - P) < 1e-9);
  assert.equal(lines[0].i, 2);
  assert.equal(lines[0].i2, 3);
  assert.equal(lines[0].t2, Date.UTC(2026, 9, 21, 22, 0));
  assert.equal(at("R1").text, `R1 ${(2 * P - 90).toFixed(2)}`);
  assert.equal(at("S1").text, `S1 ${(2 * P - 112).toFixed(2)}`);
  assert.equal(lines.length, 11);
});

test("oscillator zone, levels and extreme colouring (RSI)", () => {
  const bars = Array.from({ length: 40 }, (_, i) => bar(i * M, 100 + i)); // straight up: RSI 100
  const r = run("rsi", { bars });
  assert.deepEqual(r.levels.map((l) => l.value), [70, 50, 30]);
  assert.deepEqual([r.fills[0].from, r.fills[0].to], [70, 30]);
  assert.equal(r.plots[0].values[39], 100);
  assert.equal(r.plots[0].colors[39], "theme:up");
  const sm = run("rsi", { bars, inputs: { smoothingType: "SMA + Bollinger Bands" } });
  assert.deepEqual(sm.plots.map((p) => p.id), ["rsi", "ma", "maUpper", "maLower"]);
});

test('higher timeframe SMA uses complete buckets and never leaks their final close backward', () => {
  const bars = Array.from({length: 11}, (_, i) => bar(i * M, 100 + i));
  const inputs = { period: 1, timeframe: '5m' };
  const result = INDICATORS.sma.compute({ bars, chartTf: 60, inputs }).plots[0].values;
  assert.deepEqual([...result], [NaN, NaN, NaN, NaN, 104, 104, 104, 104, 104, 109, 109]);
  const live = INDICATORS.sma.compute({ bars, chartTf: 60, inputs: { ...inputs, waitForClose: false } });
  assert.equal(live.plots[0].values.at(-1), 110);
  const partial = INDICATORS.sma.compute({ bars: bars.slice(2), chartTf: 60, inputs });
  assert.ok(partial.plots[0].values.slice(0, 7).every(Number.isNaN));
});

test('fixed trade windows respect side, price and the inclusive first-fill boundary', () => {
  const bars = [bar(0, 100)];
  const trades = [[1,100,5,1,1],[2,100,5,1,2],[3,100,3,1,1],[1001,100,4,1,1],
    [1002,100,9,-1,1],[1003,101,9,-1,1]];
  const quantities = combine => run('bigtrades', { bars, trades, inputs: { combine, min_size: 10 } }).shapes.map(s => s.qty);
  assert.deepEqual(quantities('Same price · 1 ms'), [10]);
  assert.deepEqual(quantities('Same price · 1000 ms'), [17]);
});

test('recorded daily pivots use prior OHLC even if the chart starts mid-session', () => {
  const t = Date.UTC(2026, 11, 1, 23), dailyBars = [
    { ...bar(t, 110), o: 100, h: 120, l: 85 },
    { ...bar(t + 86400000, 95), o: 100, h: 105, l: 90 },
  ];
  const bars = [bar(t + 86400000 + M * 120, 97)];
  const result = run('pivots', { bars, dailyBars, inputs: { pivotTimeframe: 'Daily', pivotSource: 'Recorded daily candles' } });
  assert.equal(result.shapes.find(s => s.kind === 'line').price, 105);
});

test('all built-in studies accept calculation frames and return chart-aligned arrays', () => {
  const bars = Array.from({length: 151}, (_, i) => ({...bar(i*M, 100+i), bv: 3, sv: 1, fp: [[400+i, 1, 3]]}));
  for (const [id, def] of Object.entries(INDICATORS)) {
    if (def.needs.some(n => n === 'optView' || n === 'optHistory')) continue; // option snapshots have no candles to regroup
    assert.ok(def.inputs.some(x => x.name === 'timeframe'), id);
    const result = run(id, {bars, chartTf:60, inputs:{timeframe:'5m'}});
    for (const part of [...result.plots, ...(result.rows || [])]) assert.equal(part.values.length, bars.length, id);
  }
  const delta = run('delta', {bars, chartTf:60, inputs:{timeframe:'5m'}}).plots[0].values;
  assert.ok(Number.isNaN(delta[3]));
  assert.equal(delta[4], 10);
  assert.equal(delta[5], 10);
});

test('higher timeframe lines use chart coordinates at both ends', async () => {
  const {withTimeframe} = await import('../lib/timeframe.js');
  const study = withTimeframe({ inputs: [], compute: () => ({
    plots: [], fills: [], shapes: [{kind:'line', i:0, i2:1}, {kind:'line', i:1, i2:2}],
  }) });
  const bars = Array.from({length:12}, (_, i) => bar(i*M, 100+i));
  const r = study.compute({bars, chartTf:60, inputs:{timeframe:'5m',waitForClose:true}});
  assert.deepEqual(r.shapes.map(s=>[s.i,s.i2,s.t2]), [[4,9,9*M]]);
});
