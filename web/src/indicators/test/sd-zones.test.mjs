// Supply/demand zone rules: base detection, leg-out close rule, marking, zone life, overlap and HTF frames.
import test from "node:test";
import assert from "node:assert/strict";
import { findZones, buildZones, selectZones, zoneFrames, supportsZonesSymbol, sdZones } from "../sd-zones.js";
import { defaultInputs } from "../index.js";
import { registerSymbolMeta } from "../../util.js";

const M = 60000;
const bar = (k, o, h, l, c) => ({ t: k * 5 * M, o, h, l, c, v: 1 });
const D = defaultInputs("sdZones");

// drop, base (small body), rally leg-out closing above the base high
const rbr = [bar(0, 110, 111, 100, 101), bar(1, 101, 103, 99, 101.5), bar(2, 101.5, 112, 101, 111)];

test("demand zone from base + bullish leg-out, body to wick", () => {
  const z = findZones(rbr, D);
  assert.equal(z.length, 1);
  assert.equal(z[0].dir, 1);
  assert.equal(z[0].bot, 99);       // base low (wick)
  assert.equal(z[0].top, 101.5);    // base body top
  assert.equal(z[0].t, rbr[1].t);
});

test("wick to wick uses the base's full range", () => {
  const z = findZones(rbr, { ...D, marking: "Wick to wick" });
  assert.deepEqual([z[0].bot, z[0].top], [99, 103]);
});

test("leg-out must close past the base wick", () => {
  const weak = [rbr[0], rbr[1], bar(2, 101.5, 103.2, 101.4, 102.9)]; // closes below base high 103
  assert.equal(findZones(weak, D).length, 0);
  assert.equal(findZones(weak, { ...D, closePast: false }).length, 1);
});

test("supply zone mirrors demand", () => {
  const dbd = [bar(0, 100, 111, 99, 110), bar(1, 110, 112, 108, 109.5), bar(2, 109.5, 110, 98, 99)];
  const z = findZones(dbd, D);
  assert.equal(z[0].dir, -1);
  assert.deepEqual([z[0].bot, z[0].top], [109.5, 112]);
});

test("zone life: fresh, tested on wick entry, ended by wick through", () => {
  const seq = [...rbr, bar(3, 111, 115, 108, 114), bar(4, 114, 115, 101, 105)];
  let [z] = buildZones(seq, 300, D);
  assert.equal(z.tested, true); assert.equal(z.ended, false);
  [z] = buildZones([...seq, bar(5, 105, 106, 98.5, 104)], 300, D);
  assert.equal(z.ended, true);
  [z] = buildZones([...seq, bar(5, 105, 106, 98.5, 104)], 300, { ...D, endOn: "Close" });
  assert.equal(z.ended, false);
});

test("tested zones are capped to the nearest per side", () => {
  const zs = [5, 50, 20, 80].map((p, k) => ({ dir: 1, top: p + 1, bot: p, t: k, tested: true, ended: false }));
  const kept = selectZones(zs, { ...D, maxTested: 2 }, 0);
  assert.deepEqual(kept.map((z) => z.bot).sort((a, b) => a - b), [5, 20]);
});

test("higher-timeframe frames follow the master switch and chart timeframe", () => {
  assert.deepEqual(zoneFrames(D, 300), [1800]);
  assert.deepEqual(zoneFrames(D, 1800), []);
  assert.deepEqual(zoneFrames({ ...D, htfOn: false }, 300), []);
  assert.deepEqual(zoneFrames({ ...D, tf60: true, tf240: true }, 300), [1800, 3600, 14400]);
});

test("NQ, GC and every NSE symbol are supported; other markets are not", () => {
  registerSymbolMeta({ symbol: "EQ:RELIANCE", root: "EQ:RELIANCE", provider: "Dhan", tz: "Asia/Kolkata" });
  registerSymbolMeta({ symbol: "FUT:SBIN", root: "FUT:SBIN", exchange: "NSE", session: { tz: "Asia/Kolkata" } });
  assert.ok(supportsZonesSymbol("NQZ6") && supportsZonesSymbol("GCZ6") && supportsZonesSymbol("GC"));
  for (const s of ["NIFTY", "NIFTYZ6", "NIFTY_SPOT", "EQ:RELIANCE", "FUT:SBIN"]) assert.ok(supportsZonesSymbol(s), s);
  assert.ok(!supportsZonesSymbol("ES") && !supportsZonesSymbol("BTCUSD") && !supportsZonesSymbol(""));
  const r = sdZones.compute({ bars: rbr, inputs: D, symbol: "ES" });
  assert.equal(r.shapes.length, 0);
  assert.match(r.status, /only/);
});

test("NSE stock: zones draw on the chart and from 30m bars", () => {
  const h = 30 * M, t0 = Date.parse("2026-12-01T03:45:00Z"); // 09:15 IST
  const htf = [
    { t: t0, o: 110, h: 111, l: 100, c: 101 }, { t: t0 + h, o: 101, h: 103, l: 99, c: 101.5 },
    { t: t0 + 2 * h, o: 101.5, h: 112, l: 101, c: 111 },
  ];
  const chart = Array.from({ length: 24 }, (_, k) => ({ t: t0 + 3 * h + k * 5 * M, o: 111, h: 112, l: 110, c: 111, v: 1 }));
  const r = sdZones.compute({ bars: chart, inputs: D, symbol: "EQ:RELIANCE", chartTf: 300, htfBars: { 1800: htf } });
  const boxes = r.shapes.filter((s) => s.kind === "rect");
  assert.equal(boxes.length, 1);
  assert.deepEqual([boxes[0].price2, boxes[0].price], [99, 101.5]);
  const own = sdZones.compute({ bars: [...rbr, bar(3, 111, 112, 110, 111)], inputs: { ...D, htfOn: false }, symbol: "NIFTY_SPOT", chartTf: 300 });
  assert.equal(own.shapes.length, 1);
});

test("NSE 4h candles start at the 09:15 IST open", async () => {
  const { sessionResample } = await import("../sd-zones.js");
  const H = 3600000, start = Date.parse("2026-12-01T03:45:00Z");
  const h1 = Array.from({ length: 7 }, (_, k) => ({ t: start + k * H, o: k, h: k + 1, l: k - 1, c: k + 0.5, v: 1 }));
  const four = sessionResample(h1, 14400, "NIFTY");
  assert.deepEqual(four.map((b) => new Date(b.t).toISOString()), ["2026-12-01T03:45:00.000Z", "2026-12-01T07:45:00.000Z"]);
});

test("compute draws HTF boxes from htfBars on a 5m chart", () => {
  const h = 30 * M;
  const htf = [
    { t: 0, o: 110, h: 111, l: 100, c: 101 }, { t: h, o: 101, h: 103, l: 99, c: 101.5 },
    { t: 2 * h, o: 101.5, h: 112, l: 101, c: 111 },
  ];
  const chart = Array.from({ length: 24 }, (_, k) => ({ t: 3 * h + k * 5 * M, o: 111, h: 112, l: 110, c: 111, v: 1 }));
  const r = sdZones.compute({ bars: chart, inputs: D, symbol: "GCZ6", chartTf: 300, htfBars: { 1800: htf } });
  const boxes = r.shapes.filter((s) => s.kind === "rect");
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].text, "30m");
  assert.deepEqual([boxes[0].price2, boxes[0].price], [99, 101.5]);
});

test("4h candles start at the 18:00 New York session open, not UTC boundaries", async () => {
  const { sessionResample } = await import("../sd-zones.js");
  const H = 3600000, start = Date.parse("2026-10-29T22:00:00Z"); // 18:00 EDT
  const h1 = Array.from({ length: 8 }, (_, k) => ({ t: start + k * H, o: k, h: k + 1, l: k - 1, c: k + 0.5, v: 1 }));
  const four = sessionResample(h1, 14400, "GCZ6");
  assert.deepEqual(four.map((b) => new Date(b.t).toISOString()), ["2026-10-29T22:00:00.000Z", "2026-10-30T02:00:00.000Z"]);
  assert.deepEqual([four[0].o, four[0].h, four[0].l, four[0].c], [0, 4, -1, 3.5]);
});

test("a candle with body 0.55-0.6 is a base and can also be a leg-out (his 4h XAUUSD case)", () => {
  const H = 4 * 3600000, t0 = Date.parse("2026-11-04T07:00:00Z");
  const bars = [
    [4027.18, 4049.58, 4014.68, 4046.51], [4046.51, 4051.8, 4030.47, 4037.45],
    [4037.51, 4070.45, 4029.25, 4061.13], // body 0.57 of range: base by 0.6, leg-out by 0.55
  ].map(([o, h, l, c], k) => ({ t: t0 + k * H, o, h, l, c, v: 1 }));
  const z = findZones(bars, D);
  assert.equal(z.length, 1);
  assert.deepEqual([z[0].dir, z[0].bot, z[0].top], [1, 4030.47, 4046.51]);
  assert.equal(findZones(bars, { ...D, legOutBody: 0.6 }).length, 0);
});
