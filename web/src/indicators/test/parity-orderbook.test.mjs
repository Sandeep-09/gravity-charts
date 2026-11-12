import test from "node:test";
import assert from "node:assert/strict";
import { INDICATORS, resolveInputs } from "../index.js";
import { orderBookProfile } from "../parity-orderbook.js";
import {
  bookTotals, heatTotals, imbalance, depthSeries, bookProfileRows, heatProfileRows,
} from "../parity-orderbook.js";

const M = 60000;
const t0 = Date.UTC(2026, 10, 4, 14, 30);
const run = (id, ctx) => { const def = INDICATORS[id] || orderBookProfile; return def.compute({ tick: 0.25, symbol: "NQZ6", ...ctx, inputs: resolveInputs(def, ctx.inputs) }); };
const bar = (t, c = 100) => ({ t, o: c, h: c + 0.5, l: c - 0.5, c, v: 10, bv: 5, sv: 5, n: 1 });
const book = (ts, bids, asks) => ({ ts, bids, asks });

test("book totals use the tick band around the mid", () => {
  const b = book(t0, [[4000, 10, 2], [3999, 20, 3], [3990, 100, 5]], [[4001, 30, 4], [4002, 40, 6], [4010, 100, 9]]);
  const t = bookTotals(b, 2);
  assert.equal(t.mid, 4000.5);
  assert.equal(t.bid, 30); // 4000 and 3999 (1.5 ticks away); 3990 is out
  assert.equal(t.ask, 70);
  assert.equal(imbalance(70, 30), 40);
  const wide = bookTotals(b, 20);
  assert.equal(wide.bid, 130);
  assert.equal(wide.ask, 170);
  assert.ok(Number.isNaN(bookTotals({ bids: [], asks: [] }, 5).mid));
  assert.ok(Number.isNaN(bookTotals({ bids: [[4000, 5]], asks: [] }, 5).bid));
  assert.ok(Number.isNaN(bookTotals({ bids: [[4002, 5]], asks: [[4001, 6]] }, 5).mid));
});

test("heat totals read the same level format and ignore empty columns", () => {
  const col = { t: t0, b: [[4000, 5], [3999, 7]], a: [[4001, 9], [4002, 11]] };
  const t = heatTotals(col, 2);
  assert.equal(t.bid, 12);
  assert.equal(t.ask, 20);
  assert.equal(t.mid, 4000.5);
});

test("depthSeries averages heat columns per bar and lets live frames replace the newest bar", () => {
  const bars = [bar(t0), bar(t0 + M)];
  const columns = [
    { t: t0, b: [[4000, 10], [3999, 20]], a: [[4001, 30]] },
    { t: t0 + M, b: [[4000, 40]], a: [[4001, 10], [4002, 20]] },
  ];
  const heatOnly = depthSeries(bars, { columns, ticks: 5 });
  assert.equal(heatOnly.bid[0], 30);
  assert.equal(heatOnly.ask[0], 30);
  assert.equal(heatOnly.bid[1], 40);
  assert.equal(heatOnly.ask[1], 30);
  const frames = [book(t0 + M + 1000, [[4000, 5]], [[4001, 15]])];
  const withLive = depthSeries(bars, { columns, frames, ticks: 5 });
  assert.equal(withLive.bid[1], (40 + 5) / 2);
  assert.equal(withLive.ask[1], (30 + 15) / 2);
});

test("Order Book Depth draws bids above zero and asks below", () => {
  const bars = [bar(t0), bar(t0 + M)];
  const heat = [
    { t: t0, b: [[4000, 10]], a: [[4001, 30]] },
    { t: t0 + M, b: [[4000, 40]], a: [[4001, 10]] },
  ];
  const r = run("orderbookdepth", { bars, heat, inputs: { ticks: 5 } });
  assert.equal(r.plots[0].values[0], 10);
  assert.equal(r.plots[1].values[0], -30);
  assert.match(r.status, /Resting liquidity/);
  const off = run("orderbookdepth", { bars, heat: [], book: [] });
  assert.match(off.status, /unavailable/);
});

test("Order Book Pressure is the signed imbalance with a smoothed line", () => {
  const bars = [bar(t0), bar(t0 + M)];
  const heat = [
    { t: t0, b: [[4000, 50]], a: [[4001, 50]] },
    { t: t0 + M, b: [[4000, 90]], a: [[4001, 10]] },
  ];
  const r = run("orderbookpressure", { bars, heat, inputs: { ticks: 5, smooth: 1 } });
  assert.equal(r.plots[0].values[0], 0);
  assert.equal(r.plots[0].values[1], 80);
  assert.equal(r.plots[0].colors[1], r.plots[0].colors[0]);
  const av = run("orderbookpressure", { bars, heat, inputs: { ticks: 5, smooth: 2 } });
  assert.equal(av.plots[0].values[1], 40);
});

test("Order Book Profile aggregates resting size by price for live and history modes", () => {
  const b = book(t0, [[4001, 10, 1], [4000, 20, 2]], [[4002, 30, 3], [4003, 40, 4]]);
  const liveRows = bookProfileRows(b, 0.25, 60, 1);
  assert.deepEqual(liveRows.map(r => [r.strike, r.value]), [[1000, 20], [1000.25, 10], [1000.5, -30], [1000.75, -40]]);
  const cols = [
    { t: t0, b: [[4001, 10]], a: [[4002, 30]] },
    { t: t0 + M, b: [[4001, 50]], a: [[4002, 20]] },
  ];
  const hist = heatProfileRows(cols, 0.25, 60, 1);
  assert.deepEqual(hist.map(r => [r.strike, r.value]), [[1000.25, 50], [1000.5, -30]]);
  const res = run("orderbookprofile", { bars: [bar(t0)], book: b });
  assert.equal(res.optionsProfile.rows.length, 4);
  assert.match(res.status, /Live resting liquidity/);
  const hres = run("orderbookprofile", { bars: [bar(t0)], heat: cols, inputs: { mode: "History" } });
  assert.equal(hres.optionsProfile.rows.length, 2);
  assert.match(hres.status, /heat history/);
});

test("order-book panes explain a missing feed instead of drawing nothing", () => {
  const bars = [bar(t0)];
  const depth = run("orderbookdepth", { bars, heat: [], book: [] });
  assert.equal(depth.table.rows[0][0], "Order Book Depth");
  assert.match(depth.table.rows[0][1], /unavailable/i);
  const pressure = run("orderbookpressure", { bars, heat: [], book: [] });
  assert.equal(pressure.table.rows[0][0], "Order Book Pressure");
  const profile = run("orderbookprofile", { bars, heat: [], book: [] });
  assert.equal(profile.table.rows[0][0], "Order Book Profile");
  assert.equal(profile.optionsProfile.rows.length, 0);
});
