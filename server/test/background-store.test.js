import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, TradeWriter } from '../src/db.js';
import { tickOf } from '../src/config.js';
import { EventEmitter } from 'node:events';
import { Worker } from 'node:worker_threads';

test('the live writer can commit bounded backfill batches and retain their deduplication keys', async (t) => {
  const { BackgroundWriter } = await import('../src/background-store.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-writer-'));
  const db = openDb({ file: path.join(dir, 'test.db') });
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const writer = new BackgroundWriter(db);
  const rows = [['NQZ6', 1792587600000, 100, 3, 1, '9007199254740995', '9007199254740997', 'session', 1]];
  assert.equal(writer.apply('trades', { rows }), 1);
  assert.equal(writer.apply('trades', { rows }), 0);
  assert.equal(db.prepare('SELECT oid FROM trades').get().oid, '9007199254740997');
  assert.equal(db.prepare('SELECT v FROM min').get().v, 3);
  assert.throws(() => writer.apply('trades', { rows: Array(251).fill(rows[0]) }), /batch/);
  assert.throws(() => writer.apply('heat', { sym: 'NQZ6', cols: Array(31).fill({}) }), /batch/);
});

test('the ingest worker acknowledges a backfill write only after it is visible in SQLite', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-ingest-writer-'));
  const file = path.join(dir, 'gravity.db');
  openDb({ file }).close();
  const probe = path.join(dir, 'probe'); fs.mkdirSync(path.join(probe, 'events'), { recursive: true });
  const contracts = path.join(dir, 'contracts.json'); fs.writeFileSync(contracts, JSON.stringify({ active: { NQ: 'NQZ6' } }));
  const worker = new Worker(new URL('../src/ingest-worker.js', import.meta.url), { env: {
    ...process.env, GC_DATA_DIR: dir, GC_PROBE_DIR: probe, GC_CONTRACTS_FILE: contracts,
  } });
  t.after(async () => { await worker.terminate(); fs.rmSync(dir, { recursive: true, force: true }); });
  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('backfill write was not acknowledged')), 15000);
    worker.on('message', (m) => { if (m.type === 'writeRes' && m.id === 42) { clearTimeout(timer); resolve(m); } });
    worker.once('error', (e) => { clearTimeout(timer); reject(e); });
    worker.postMessage({ type: 'writeReq', id: 42, op: 'trades', args: {
      rows: [['NQZ6', 1792587600000, 100, 3, 1, null, null, 'session', 1]],
    } });
  });
  assert.equal(result.error, undefined);
  assert.equal(result.data, 1);
  const reader = openDb({ file, readOnly: true });
  try { assert.equal(reader.prepare('SELECT sum(size) AS v FROM trades').get().v, 3); }
  finally { reader.close(); }
});

test('retention deletes bounded batches for one contract and keeps newer aggregates', async (t) => {
  const { BackgroundWriter } = await import('../src/background-store.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-retention-'));
  const db = openDb({ file: path.join(dir, 'test.db') });
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = Date.UTC(2026, 9, 21, 13);
  const rows = Array.from({ length: 300 }, (_, i) => ['NQZ6', base + i, 100, 1, 1, null, null, 'session', i]);
  rows.push(['NQZ6', base + 120_000, 101, 5, 1, null, null, 'session', 301]);
  rows.push(['GCZ6', base, 4000, 2, 1, null, null, 'gold', 1]);
  new TradeWriter(db, tickOf).insert(rows);
  const writer = new BackgroundWriter(db);
  const args = { sym: 'NQZ6', cutoff: base + 60_000 };
  assert.equal(writer.apply('retention', args), 252);
  assert.equal(writer.apply('retention', args), 50);
  assert.equal(writer.apply('retention', args), 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM trades').get().n, 2);
  assert.equal(db.prepare('SELECT v FROM min WHERE sym=?').get('NQZ6').v, 5);
});

test('backfill waits for committed acknowledgements and splits trade batches before saving progress', async (t) => {
  const { BackgroundStore, BackgroundWriter } = await import('../src/background-store.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-backfill-client-'));
  const db = openDb({ file: path.join(dir, 'test.db') });
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const writer = new BackgroundWriter(db), transport = new EventEmitter(), batchSizes = [];
  transport.send = (m, callback) => {
    if (m.op === 'trades') batchSizes.push(m.args.rows.length);
    setImmediate(() => {
      try { transport.emit('message', { type: 'storeResult', id: m.id, data: writer.apply(m.op, m.args) }); }
      catch (e) { transport.emit('message', { type: 'storeResult', id: m.id, error: e.message }); }
      callback?.(null);
    });
  };
  const store = new BackgroundStore(transport);
  t.after(() => store.close());
  const rows = Array.from({ length: 503 }, (_, i) => ['NQZ6', 1792587600000 + i, 100, 1, 1, null, null, 'session', i]);
  const pending = store.trades(rows);
  assert.equal(db.prepare('SELECT count(*) AS n FROM trades').get().n, 0);
  assert.equal(await pending, 503);
  await store.progress('tradesdb.rowid', 503);
  await store.done('/recording.gz', 'gz');
  assert.deepEqual(batchSizes, [250, 250, 3]);
  assert.equal(db.prepare('SELECT v FROM kv WHERE k=?').get('tradesdb.rowid').v, '503');
  assert.equal(db.prepare('SELECT done FROM files WHERE path=?').get('/recording.gz').done, 1);
});
