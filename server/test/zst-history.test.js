import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { CONFIG } from '../src/config.js';
import { eventsDir } from '../src/probe.js';
import { listArchives, readPlan, replayArchive } from '../src/zst-history.js';

const zstd = ['/usr/bin/zstd', '/opt/homebrew/bin/zstd', '/usr/local/bin/zstd'].find((p) => fs.existsSync(p));

const lv = (price, size, isAsk) => ({ is_ask: isAsk, price, size, order_count_reported: 1, orders: [{ exchange_order_id: `o${price}`, quantity: size }] });
const env = (session, seq, ms, type, data) => JSON.stringify({ event_schema: 1, session, seq, received_at_ms: ms, type, replay: false, data });

function segment(session, seg, t0, bid) {
  return [
    env(session, seg * 100, t0, 'segment_start', { segment: seg }),
    env(session, seg * 100 + 1, t0, 'checkpoint', { reason: 'segment_start', book_known: true, book: { 'bid:0': lv(bid, 2, false), 'ask:0': lv(bid + 0.25, 3, true) } }),
    env(session, seg * 100 + 2, t0 + 400, 'trade', { source_at_ms: t0 + 350, price: bid, volume_float: 1, is_ask_tick: false, aggregate_exchange_order_id: 'A', exchange_order_id: 'B' }),
    env(session, seg * 100 + 3, t0 + 1500, 'depth_diff', { upsert: { 'bid:0': lv(bid, 7, false) }, deleted: [] }),
    env(session, seg * 100 + 4, t0 + 2600, 'metrics', {}),
    env(session, seg * 100 + 5, t0 + 2700, 'segment_end', { next_segment: seg + 1 }),
  ].join('\n') + '\n';
}

test('zst day packs replay heat + trades by manifest segment, skipping covered segments', { skip: !zstd && 'zstd not installed' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-zst-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  CONFIG.zstdBin = zstd;
  const session = '11111111-2222-3333-4444-555555555555';
  const folder = 'NQZ6-abcd1234';
  fs.mkdirSync(path.join(dir, folder));
  const t0 = Date.UTC(2026, 9, 20, 14, 0, 0);
  const segs = [segment(session, 1, t0, 100), segment(session, 2, t0 + 10_000, 101), segment(session, 3, t0 + 20_000, 102)];
  // Segment 3 is a crash tail: no trailing newline.
  segs[2] = segs[2].slice(0, -1);
  const raw = path.join(dir, 'raw.jsonl');
  fs.writeFileSync(raw, segs.join(''));
  const base = `2026-10-20-${session}`;
  const zst = path.join(dir, folder, `${base}.jsonl.zst`);
  execFileSync(zstd, ['-q', '-3', '--long=30', raw, '-o', zst]);
  const names = [1, 2, 3].map((n) => `${base}-${String(n).padStart(6, '0')}.jsonl${n === 3 ? '' : '.gz'}`);
  fs.writeFileSync(path.join(dir, folder, `${base}.jsonl.manifest.json`), JSON.stringify({
    symbol_dir: folder, utc_date: '2026-10-20', session, raw_bytes: Buffer.byteLength(segs.join('')),
    segments: segs.map((s, i) => ({ file: names[i], bytes: Buffer.byteLength(s) })),
  }));
  // A pack without a manifest (still being written) and another contract are ignored.
  fs.writeFileSync(path.join(dir, folder, `2026-10-21-${session}.jsonl.zst`), 'x');

  const list = listArchives(dir, new Set(['NQZ6']), '2026-10-01');
  assert.equal(list.length, 1);
  const plan = readPlan(list[0]);
  assert.equal(plan.segs.length, 3);
  assert.equal(plan.segs[1].key, path.join(eventsDir(), folder, names[1]));
  assert.equal(plan.segs[2].key, path.join(eventsDir(), folder, `${names[2]}.gz`));

  // Segment 2 is already covered (e.g. by the live/gz backfill).
  const done = new Set([plan.segs[1].key]);
  const writes = { trades: [], heat: [], done: [] };
  const store = {
    trades: async (rows) => { writes.trades.push(...rows); return rows.length; },
    heat: async (sym, cols) => { writes.heat.push(...cols.map((c) => ({ sym, ...c }))); return cols.length; },
    done: async (key, kind) => { writes.done.push([key, kind]); done.add(key); return true; },
  };
  const state = { segments: 0, columns: 0, trades: 0, bytes: 0, current: null };
  const ctx = { store, state, throttle: async () => {}, isDone: (k) => done.has(k), onChild: () => {} };
  const r = await replayArchive(list[0], ctx);
  assert.deepEqual(r, { processed: 2, skipped: 1 });
  assert.deepEqual(writes.done, [[plan.segs[0].key, 'zst'], [plan.segs[2].key, 'zst']]);
  assert.deepEqual(writes.trades.map((x) => [x[0], x[1], x[2]]), [['NQZ6', t0 + 350, 100], ['NQZ6', t0 + 20_350, 102]]);
  // Segment 1: seconds 0 and 1 from the clock, second 2 flushed at the segment end (next one is skipped).
  const s1 = writes.heat.filter((c) => c.t < t0 + 10_000).map((c) => [c.t - t0, c.b[0]]);
  assert.deepEqual(s1, [[0, [400, 2]], [1000, [400, 7]], [2000, [400, 7]]]);
  const s3 = writes.heat.filter((c) => c.t >= t0 + 20_000).map((c) => [c.t - t0, c.b[0]]);
  assert.deepEqual(s3, [[20_000, [408, 2]], [21_000, [408, 7]], [22_000, [408, 7]]]);
  assert.equal(writes.heat.some((c) => c.t >= t0 + 10_000 && c.t < t0 + 20_000), false);

  // A second run decompresses but parses nothing.
  const again = await replayArchive(list[0], { ...ctx, store: { ...store, done: async () => assert.fail('nothing to mark') } });
  assert.deepEqual(again, { processed: 0, skipped: 3 });
});

test('backfill minute blobs: inserted when the minute is empty, merged keeping existing columns otherwise', async (t) => {
  const { openDb } = await import('../src/db.js');
  const { BackgroundWriter, BackgroundStore } = await import('../src/background-store.js');
  const { decodeMinuteRaw, rawToApi } = await import('../src/heat.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-blob-'));
  const db = openDb({ file: path.join(dir, 't.db') });
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const writer = new BackgroundWriter(db);
  // In-process transport standing in for the IPC channel.
  const listeners = {};
  const transport = {
    on: (ev, fn) => { listeners[ev] = fn; }, removeListener: () => {},
    send: (msg, cb) => { cb && cb(); queueMicrotask(() => listeners.message({ type: 'storeResult', id: msg.id, data: writer.apply(msg.op, msg.args) })); },
  };
  const store = new BackgroundStore(transport);
  const m = Date.UTC(2026, 9, 20, 14, 0);
  const col = (t, size) => ({ t, lo: 100, hi: 102, b: [[101, size]], a: [] });
  writer.heat.write('NQZ6', [col(m + 1000, 9)], true); // a live column already stored
  assert.equal(await store.heatBlobs('NQZ6', [col(m, 1), col(m + 1000, 2), col(m + 61_000, 3)]), 3);
  const get = (mm) => decodeMinuteRaw(db.prepare('SELECT blob FROM heat WHERE sym=? AND m=?').get('NQZ6', mm).blob, mm).map((c) => [c.t - m, rawToApi(c).b]);
  assert.deepEqual(get(m), [[0, [[101, 1]]], [1000, [[101, 9]]]]);   // existing column kept
  assert.deepEqual(get(m + 60_000), [[61_000, [[101, 3]]]]);          // empty minute inserted as sent
});

test('archive completion markers never get ahead of buffered heat columns', { skip: !zstd && 'zstd not installed' }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-zst-durable-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  CONFIG.zstdBin = zstd;
  const session = '11111111-2222-3333-4444-555555555555', folder = 'NQZ6-abcd1234';
  const t0 = Date.UTC(2026, 9, 20, 14);
  const parts = [segment(session, 1, t0, 100), segment(session, 2, t0 + 10_000, 101)];
  const raw = path.join(dir, 'raw.jsonl'), file = path.join(dir, 'archive.zst'), manifest = path.join(dir, 'manifest.json');
  fs.writeFileSync(raw, parts.join('')); execFileSync(zstd, ['-q', '-3', raw, '-o', file]);
  fs.writeFileSync(manifest, JSON.stringify({ segments: parts.map((s,i) => ({ file: `seg-${i}.jsonl.gz`, bytes: Buffer.byteLength(s) })) }));
  const heat = [], done = [];
  const a = { file, manifest, folder, session, contract: 'NQZ6', date: '2026-10-20' };
  const keys = readPlan(a).segs.map(s => s.key);
  const store = {
    trades: async rows => rows.length,
    heat: async (sym, cols) => { heat.push(...cols); },
    done: async key => {
      const finalSecond = key === keys[0] ? t0 + 2000 : t0 + 12000;
      assert.ok(heat.some(c => c.t === finalSecond), 'segment marked done before its final heat second was committed');
      done.push(key);
    },
  };
  await replayArchive(a, { store, state: { segments:0, columns:0, trades:0, bytes:0 },
    isDone:()=>false, throttle:async()=>{}, onChild:()=>{} });
  assert.deepEqual(done, keys);
});
