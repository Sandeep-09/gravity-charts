import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, TradeWriter, HeatWriter } from '../src/db.js';
import { Queries } from '../src/queries.js';
import { tickOf } from '../src/config.js';
import { setTimeout as delay } from 'node:timers/promises';
import { liveToRaw } from '../src/heat.js';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-history-'));
  const file = path.join(dir, 'test.db');
  const db = openDb({ file });
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = Date.UTC(2026, 9, 21, 13);
  new TradeWriter(db, tickOf).insert([
    ['NQZ6', base, 100, 2, 1, '9007199254740995', '9007199254740997', 'session', 1],
    ['NQZ6', base + 500, 100.25, 3, -1, null, null, 'session', 2],
    ['NQZ6', base + 60_000, 99.75, 1, 1, null, null, 'session', 3],
  ]);
  return { file, db, base };
}

test('history worker returns the same bars, footprints, trades and profiles as the existing queries', async (t) => {
  const { HistoryReader } = await import('../src/history.js');
  const { file, db, base } = fixture(t);
  const reader = new HistoryReader({ file });
  t.after(() => reader.close());
  const q = new Queries(db, tickOf);
  const args = { sym: 'NQZ6', tf: 60, from: base, to: base + 120_000, limit: 500, fp: true, min: 1, va: 0.7 };
  const decode = async (op) => JSON.parse((await reader.run(op, args)).toString());
  assert.deepEqual((await decode('bars')).bars, q.bars(args));
  assert.deepEqual((await decode('trades')).trades, q.trades(args));
  assert.deepEqual((await decode('bigtrades')).trades, q.bigtrades(args));
  const profile = await decode('profile');
  assert.deepEqual(profile, { symbol: 'NQZ6', tick: 0.25, ...q.profile(args) });
  const summary = await reader.run('summaries', { symbols: ['NQZ6'], sessionOpen: base });
  assert.deepEqual(summary.NQZ6, { last: q.lastTrade('NQZ6'), prev: null, day: q.daySums('NQZ6', base) });
});

test('heat history includes uncommitted live columns and sees corrections to a stored minute', async (t) => {
  const { HistoryReader } = await import('../src/history.js');
  const { file, db, base } = fixture(t);
  const hw = new HeatWriter(db);
  const stored = { t: base, lo: 399, hi: 402, b: [[400, 2]], a: [[401, 3]] };
  hw.write('NQZ6', [stored], true);
  const reader = new HistoryReader({ file });
  t.after(() => reader.close());
  const live = { ...stored, t: base + 1000, b: [[400, 7]] };
  reader.heat('NQZ6', liveToRaw(live));
  const args = { sym: 'NQZ6', from: base, to: base + 2000, resMs: 1000, lo: -Infinity, hi: Infinity };
  const get = async () => JSON.parse((await reader.run('heatmap', args)).toString());
  const first = await get();
  assert.equal(first.cols.length, 2);
  assert.deepEqual(first.cols[1].b, [[400, 7]]);
  hw.write('NQZ6', [{ ...stored, b: [[400, 8]] }], true);
  const corrected = await get();
  assert.deepEqual(corrected.cols[0].b, [[400, 8]]);
  assert.deepEqual(corrected.cols[1].b, [[400, 7]]);
});

const slowWorker = new URL('./fixtures/slow-history-worker.js', import.meta.url);

test('expensive history work leaves the parent event loop responsive and bounds its waiting queue', async (t) => {
  const { HistoryReader } = await import('../src/history.js');
  const reader = new HistoryReader({ workerFile: slowWorker, maxQueue: 1 });
  t.after(() => reader.close());
  await reader.run('echo', {});
  let completed = false;
  const slow = reader.run('block', { ms: 200 }).then(() => { completed = true; });
  const waiting = reader.run('echo', {});
  await assert.rejects(reader.run('echo', {}), /queue is full/);
  await delay(40);
  assert.equal(completed, false, 'parent timers must run while the worker is blocked');
  await Promise.all([slow, waiting]);
});

test('a disconnected client can cancel a queued history request without filling the queue', async (t) => {
  const { HistoryReader } = await import('../src/history.js');
  const reader = new HistoryReader({ workerFile: slowWorker, maxQueue: 1 });
  t.after(() => reader.close());
  await reader.run('echo', {});
  const slow = reader.run('block', { ms: 200 });
  const controller = new AbortController();
  const cancelled = reader.run('echo', {}, { signal: controller.signal });
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  const next = reader.run('echo', {});
  await Promise.all([slow, next]);
});

test('cached closed bars reflect a late backfill commit', async t => {
  const { HistoryReader } = await import('../src/history.js');
  const { file, db, base } = fixture(t);
  const reader = new HistoryReader({ file });
  t.after(() => reader.close());
  const args = { sym: 'NQZ6', tf: 60, from: base, to: base + 120000, limit: 500, fp: true };
  const get = async () => JSON.parse((await reader.run('bars', args)).toString());
  const before = await get();
  assert.deepEqual(await get(), before);
  new TradeWriter(db, tickOf).insert([['NQZ6', base + 250, 100.5, 7, 1, null, null, 'late', 1]]);
  const after = await get();
  assert.equal(after.bars[0].v, before.bars[0].v + 7);
  assert.deepEqual(after.bars, new Queries(db, tickOf).bars(args));
});
