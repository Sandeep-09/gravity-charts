import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, TradeWriter } from '../src/db.js';
import { Queries } from '../src/queries.js';
import { bigTrades, valueArea } from '../src/analytics.js';
import { sessionStart, bucketOf, etToUtc } from '../src/time.js';
import { tickOf } from '../src/config.js';
import { encodeMinute, decodeMinuteRaw, downsample, rawToApi, mergeMinute, liveToRaw } from '../src/heat.js';

const here = path.dirname(fileURLToPath(import.meta.url));

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-test-'));
  return openDb({ file: path.join(dir, 't.db') });
}

// ---------------- sessions / alignment ----------------
test('session start is 18:00 New York, across DST', () => {
  // 2026-10-21 13:00 ET (EDT, UTC-4) -> session opened 2026-10-20 18:00 EDT = 22:00 UTC
  assert.equal(sessionStart(Date.UTC(2026, 9, 21, 17, 0)), Date.UTC(2026, 9, 20, 22, 0));
  // 2026-10-21 19:00 ET -> same day 18:00 EDT
  assert.equal(sessionStart(Date.UTC(2026, 9, 21, 23, 0)), Date.UTC(2026, 9, 21, 22, 0));
  // Winter (EST, UTC-5): 2026-12-15 10:00 ET -> 2026-12-14 23:00 UTC
  assert.equal(sessionStart(Date.UTC(2026, 11, 15, 15, 0)), Date.UTC(2026, 11, 14, 23, 0));
  // DST end weekend: Sunday 2026-11-01 18:00 EST = 23:00 UTC
  assert.equal(sessionStart(Date.UTC(2026, 10, 2, 1, 0)), Date.UTC(2026, 10, 1, 23, 0));
  assert.equal(etToUtc(2026, 3, 8, 18), Date.UTC(2026, 2, 8, 22, 0)); // DST start day, 18:00 EDT
});

test('buckets up to 1h are floor(ts / tf) * tf; 2h, 4h and daily anchor to the 18:00 ET session open', () => {
  const ts = Date.UTC(2026, 9, 21, 13, 37, 42, 123);
  assert.equal(bucketOf(ts, 300), Date.UTC(2026, 9, 21, 13, 35));
  assert.equal(bucketOf(ts, 3600), Date.UTC(2026, 9, 21, 13, 0));
  // EDT: session opens 22:00 UTC, so 4h candles start 22, 02, 06, 10, 14, 18 UTC (as TradingView draws CME)
  assert.equal(bucketOf(ts, 14400), Date.UTC(2026, 9, 21, 10, 0));
  // EST (after 1 Nov): session opens 23:00 UTC, candles 23, 03, 07, 11, 15, 19 UTC
  assert.equal(bucketOf(Date.UTC(2026, 10, 4, 15, 10), 14400), Date.UTC(2026, 10, 4, 15, 0));
  assert.equal(bucketOf(ts, 1), Date.UTC(2026, 9, 21, 13, 37, 42));
  assert.equal(bucketOf(ts, 86400), Date.UTC(2026, 9, 20, 22, 0));
});

// ---------------- bars + footprint ----------------
function seed(db) {
  const tw = new TradeWriter(db, tickOf);
  const base = Date.UTC(2026, 9, 21, 13, 0); // 09:00 ET
  const rows = [];
  let seq = 0;
  const add = (dt, price, size, side) => rows.push(['NQZ6', base + dt, price, size, side, 'a', 'o', 'S1', ++seq]);
  add(0, 100, 1, 1);
  add(500, 100.25, 2, -1);
  add(59_999, 100.5, 3, 1);       // still minute 0, bar 0
  add(60_000, 99.75, 1, -1);      // minute 1
  add(299_999, 101, 4, 1);        // last ms of the first 5-minute bar
  add(300_000, 100, 5, -1);       // first ms of the next 5-minute bar
  add(300_000, 100, 1, 1);
  tw.insert(rows);
  // Re-inserting the same (session, seq) must not double count.
  tw.insert(rows.slice(0, 3));
  // A late trade arriving out of order, in the middle of the first minute.
  tw.insert([['NQZ6', base + 30_000, 100, 2, 1, 'b', 'o', 'S1', 100]]);
  return base;
}

test('bars: OHLCV, delta and footprint align with floor(ts/tf)*tf, dedupe on (session, seq)', () => {
  const db = tempDb();
  const base = seed(db);
  const Q = new Queries(db, tickOf);
  const b5 = Q.bars({ sym: 'NQZ6', tf: 300, from: base, to: base + 600_000, limit: 500, fp: true });
  assert.equal(b5.length, 2);
  assert.deepEqual({ ...b5[0], fp: undefined }, { t: base, o: 100, h: 101, l: 99.75, c: 101, v: 13, bv: 10, sv: 3, n: 6, fp: undefined });
  assert.deepEqual(b5[0].fp, [[399, 1, 0], [400, 0, 3], [401, 2, 0], [402, 0, 3], [404, 0, 4]]);
  assert.deepEqual({ ...b5[1], fp: undefined }, { t: base + 300_000, o: 100, h: 100, l: 100, c: 100, v: 6, bv: 1, sv: 5, n: 2, fp: undefined });
  assert.deepEqual(b5[1].fp, [[400, 5, 1]]);
  assert.equal(b5[0].fp.reduce((s, r) => s + r[1] + r[2], 0), b5[0].v);

  // Sub-minute bars come from the per-second table.
  const b1 = Q.bars({ sym: 'NQZ6', tf: 1, from: base, to: base + 1000, limit: 10, fp: false });
  assert.deepEqual(b1.map((b) => [b.t, b.o, b.c, b.v, b.n]), [[base, 100, 100.25, 3, 2]]);
  assert.equal(b1[0].fp, undefined);

  // Without `from`: the last `limit` bars ending at `to`.
  const last = Q.bars({ sym: 'NQZ6', tf: 60, to: base + 600_000, limit: 2, fp: false });
  assert.deepEqual(last.map((b) => b.t), [base + 240_000, base + 300_000]);

  // Daily bar anchored at 18:00 ET of the previous evening.
  const d = Q.bars({ sym: 'NQZ6', tf: 86400, to: base + 600_000, limit: 5, fp: false });
  assert.equal(d.length, 1);
  assert.equal(d[0].t, Date.UTC(2026, 9, 20, 22, 0));
  assert.equal(d[0].v, 19);
});

test('profile is exact over arbitrary ms ranges (minute + second + raw-trade edges)', () => {
  const db = tempDb();
  const base = seed(db);
  const Q = new Queries(db, tickOf);
  const all = Q.profile({ sym: 'NQZ6', from: base, to: base + 600_000, va: 0.7 });
  assert.equal(all.total, 19);
  // [base+400, base+299_999]: excludes the first trade (dt 0), includes the 500 ms one.
  const part = Q.profile({ sym: 'NQZ6', from: base + 400, to: base + 299_999, va: 0.7 });
  assert.equal(part.total, 12);
  assert.deepEqual(part.rows, [[399, 1, 0], [400, 0, 2], [401, 2, 0], [402, 0, 3], [404, 0, 4]]);
});

test('trades endpoint ordering and limit', () => {
  const db = tempDb();
  const base = seed(db);
  const Q = new Queries(db, tickOf);
  const t = Q.trades({ sym: 'NQZ6', to: base + 600_000, limit: 3 });
  assert.equal(t.length, 3);
  assert.deepEqual(t.map((r) => r[0]), [base + 299_999, base + 300_000, base + 300_000]);
  const f = Q.trades({ sym: 'NQZ6', from: base, to: base + 1000, limit: 100 });
  assert.deepEqual(f[0], [base, 100, 1, 1, 'a', 'o']);
});

// ---------------- value area ----------------
test('value area: start at POC, add the larger neighbour, ties go below', () => {
  const rows = [[1, 5, 0], [2, 10, 0], [3, 20, 0], [4, 10, 0], [5, 5, 0]]; // total 50, target 35
  // POC=3 (20). below 10 vs above 10 -> tie goes below: 2 (30). below 5 vs above 10 -> 4 (40) >= 35.
  assert.deepEqual(valueArea(rows, 0.7), { poc: 3, vah: 4, val: 2, total: 50 });
  // Sparse rows: neighbours are the adjacent existing rows.
  assert.deepEqual(valueArea([[10, 1, 1], [20, 3, 3], [30, 0, 1]], 0.5), { poc: 20, vah: 20, val: 20, total: 9 });
  // One side exhausted: keep extending the other side.
  assert.deepEqual(valueArea([[1, 9, 0], [2, 1, 0], [3, 1, 0]], 1), { poc: 1, vah: 3, val: 1, total: 11 });
  assert.deepEqual(valueArea([], 0.7), { poc: null, vah: null, val: null, total: 0 });
});

// ---------------- big trades ----------------
test('big trades match bigtrades.py (MotiveWave AggregateFilter) on 400 random fills', () => {
  const cases = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'bigtrades-cases.json'), 'utf8'));
  for (const c of cases) {
    const out = bigTrades(c.fills, c.min);
    assert.equal(out.length, c.out.length, `min=${c.min}`);
    assert.deepEqual(out, c.out, `min=${c.min}`);
  }
});

test('big trades: rule details', () => {
  // 1. same aggressor id merges; 2. same side+price within 100 ms of group start merges
  const fills = [
    [0, 10, 1, 1, '7'], [0, 10.25, 1, 1, '7'],   // one order: VWAP 10.125, id 7
    [50, 10, 2, -1, '0'], [100, 10, 1, -1, null], // zero ids: period merge (same side/price, <=100 ms)
    [151, 10, 1, -1, null],                     // 151 - 50 > 100: new group
  ];
  assert.deepEqual(bigTrades(fills, 1), [[0, 10.125, 2, 1, 2, '7'], [100, 10, 3, -1, 2, null], [151, 10, 1, -1, 1, null]]);
  assert.deepEqual(bigTrades(fills, 3), [[100, 10, 3, -1, 2, null]]);
});

// ---------------- heatmap ----------------
test('heat minute blob round-trips with delta coding and shifting ranges', () => {
  const m = Date.UTC(2026, 9, 21, 13, 0);
  const cols = [
    { t: m, lo: 100, hi: 110, b: [[105, 3], [104, 7]], a: [[106, 2], [110, 9]] },
    { t: m + 1000, lo: 101, hi: 111, b: [[105, 4]], a: [[106, 2], [111, 1]] },
    { t: m + 5000, lo: 90, hi: 100, b: [[100, 1]], a: [] },
  ];
  const back = decodeMinuteRaw(encodeMinute(cols), m).map((c) => rawToApi(c));
  assert.deepEqual(back, [
    { t: m, b: [[105, 3], [104, 7]], a: [[106, 2], [110, 9]] },
    { t: m + 1000, b: [[105, 4]], a: [[106, 2], [111, 1]] },
    { t: m + 5000, b: [[100, 1]], a: [] },
  ]);
  // merge: keep-existing vs overwrite
  const blob = encodeMinute(cols);
  const repl = [{ t: m + 1000, lo: 101, hi: 111, b: [[105, 99]], a: [] }];
  assert.equal(mergeMinute(blob, m, repl, false), null);
  const merged = decodeMinuteRaw(mergeMinute(blob, m, repl, true), m).map((c) => rawToApi(c));
  assert.deepEqual(merged[1].b, [[105, 99]]);
});

test('heat downsampling keeps the max per level in each window and clips lo/hi', () => {
  const cols = [
    liveToRaw({ t: 0, lo: 0, hi: 10, b: [[5, 3], [4, 1]], a: [[6, 2]] }),
    liveToRaw({ t: 1000, lo: 0, hi: 10, b: [[5, 1], [4, 8]], a: [[6, 5], [7, 1]] }),
    liveToRaw({ t: 2000, lo: 0, hi: 10, b: [[5, 2]], a: [] }),
    liveToRaw({ t: 5000, lo: 0, hi: 10, b: [[3, 4]], a: [[9, 9]] }),
  ];
  assert.deepEqual(downsample(cols, 5000), [
    { t: 0, b: [[5, 3], [4, 8]], a: [[6, 5], [7, 1]] },
    { t: 5000, b: [[3, 4]], a: [[9, 9]] },
  ]);
  assert.deepEqual(downsample(cols, 5000, 5, 6), [
    { t: 0, b: [[5, 3]], a: [[6, 5]] },
    { t: 5000, b: [], a: [] },
  ]);
  assert.equal(downsample(cols, 1000).length, 4);
  assert.deepEqual(downsample(cols, 1000)[1], { t: 1000, b: [[5, 1], [4, 8]], a: [[6, 5], [7, 1]] });
});
