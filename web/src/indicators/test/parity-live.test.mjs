import test from "node:test";
import assert from "node:assert/strict";
import {
  attachLiveSources, detachLiveSources, pushBook, pushHeat, liveBook, liveBookFrames,
  liveHeatColumns, heatRange, profileRange, volIndexSeries, cotSeries, fredSeries,
  openInterestSeries, requestCached, resetLiveData,
} from "../parity-live.js";

const t0 = Date.UTC(2026, 10, 4, 14, 30);

test.afterEach(() => resetLiveData());

test("book and heat frames are kept bounded and readable by symbol", () => {
  pushBook({ symbol: "NQZ6", ts: t0, bids: [[4000, 5]], asks: [[4001, 6]] });
  pushBook({ symbol: "NQZ6", ts: t0 + 100, bids: [[4000, 7]], asks: [[4001, 8]] });
  assert.equal(liveBook("NQZ6").bids[0][1], 7);
  assert.equal(liveBookFrames("NQZ6").length, 2);
  pushHeat({ symbol: "NQZ6", t: t0, b: [[4000, 5]], a: [[4001, 6]] });
  pushHeat({ symbol: "NQZ6", t: t0 + 1000, b: [[4000, 9]], a: [[4001, 10]] });
  assert.deepEqual(liveHeatColumns("NQZ6").map(c => c.t), [t0, t0 + 1000]);
  // out-of-order columns are inserted in time order
  pushHeat({ symbol: "NQZ6", t: t0 + 500, b: [], a: [] });
  assert.deepEqual(liveHeatColumns("NQZ6").map(c => c.t), [t0, t0 + 500, t0 + 1000]);
  assert.equal(liveBook("GCZ6"), null);
});

test("a root lookup finds the concrete contract bucket and vice versa", () => {
  pushBook({ symbol: "NQZ6", ts: t0, bids: [[4000, 5]], asks: [[4001, 6]] });
  pushHeat({ symbol: "NQZ6", t: t0, b: [[4000, 5]], a: [[4001, 6]] });
  assert.equal(liveBook("NQ").bids[0][1], 5);
  assert.equal(liveBookFrames("NQ").length, 1);
  assert.equal(liveHeatColumns("NQ").length, 1);
  pushBook({ symbol: "GC", ts: t0, bids: [[4000, 9]], asks: [[4001, 9]] });
  assert.equal(liveBook("GCZ6").bids[0][1], 9);
  assert.equal(liveBook("ESZ6"), null);
});

test("the host request cache is used for heat, profile and external series", () => {
  const calls = [];
  const fake = {
    changed() {},
    get(key, url, ttl) {
      calls.push({ key, url, ttl });
      if (url.startsWith("/api/heatmap")) return { status: "ready", value: { cols: [{ t: t0, b: [], a: [] }] } };
      if (url.startsWith("/api/profile")) return { status: "ready", value: { rows: [[4000, 1, 2]] } };
      if (url.includes("volindex")) return { status: "ready", value: { status: "ready", points: [[t0, 20]] } };
      return { status: "loading", value: null };
    },
  };
  attachLiveSources(fake);
  const h = heatRange("NQZ6", t0, t0 + 60000, 60000);
  assert.equal(h.status, "ready");
  assert.equal(h.value.cols.length, 1);
  assert.match(calls[0].url, /res=60000/);
  const p = profileRange("NQZ6", t0, t0 + 60000, 0.7);
  assert.equal(p.value.rows[0][2], 2);
  assert.match(calls[1].url, /va=0.7/);
  assert.equal(volIndexSeries("NQZ6").status, "ready");
  assert.match(calls[2].url, /\/api\/ext\/volindex\?symbol=NQZ6/);
  const cot = cotSeries("GCZ6");
  assert.equal(cot.status, "loading");
  assert.match(calls[3].url, /\/api\/ext\/cot\?symbol=GCZ6/);
  assert.equal(fredSeries("DGS10").status, "loading");
  assert.match(calls[4].url, /\/api\/ext\/series\?id=DGS10/);
  assert.equal(openInterestSeries("NQZ6").status, "loading");
  detachLiveSources();
  assert.equal(requestCached("x", "/x", 1000), null);
});

test("detaching stops the live redraw callback", () => {
  let changed = 0;
  attachLiveSources({ changed: () => changed++ });
  detachLiveSources();
  assert.equal(requestCached("k", "/u", 1000), null);
  assert.equal(changed, 0);
});

test('stale book receipts expire and a specific contract cannot inherit another month', () => {
  pushBook({ symbol: 'NQZ6', ts: t0, bids: [[4000, 5]], asks: [[4001, 6]] }, 1000);
  assert.equal(liveBook('NQZ6', 16000).bids[0][1], 5);
  assert.equal(liveBook('NQZ6', 16001), null);
  assert.deepEqual(liveBookFrames('NQZ6', 16001), []);
  assert.equal(liveBook('NQH7', 1001), null);
  pushBook({ symbol: 'NQH7', ts: t0 + 1000, bids: [[4100, 9]], asks: [[4101, 10]] }, 1001);
  assert.equal(liveBook('NQ', 1002).bids[0][1], 9);
  pushBook({ symbol: 'NQH7', ts: t0 - 1000, bids: [[4100, 1]], asks: [[4101, 1]] }, 1003);
  assert.equal(liveBook('NQH7', 1004).bids[0][1], 9);
});
