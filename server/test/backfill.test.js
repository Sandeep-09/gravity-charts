import { Worker } from 'node:worker_threads';
import { on } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
// Runs the real backfill process against recordings in a temp folder, with this test as the parent that owns the database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fork } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { BackgroundWriter } from '../src/background-store.js';

const SCRIPT = fileURLToPath(new URL('../src/backfill.js', import.meta.url));
const SID = '11111111-2222-3333-4444-555555555555', HOUR = 3600e3;
const T0 = Math.floor((Date.now() - 24 * HOUR) / 60000) * 60000;
const DATE = new Date(T0).toISOString().slice(0, 10);

const lv = (price, size) => ({ price, size, order_count_reported: 1, orders: [{ exchange_order_id: 'o', quantity: size }] });
const env = (seq, ms, type, data, extra) => JSON.stringify({ event_schema: 1, session: SID, seq, received_at_ms: ms, type, replay: false, data, ...extra });
const trade = (seq, ms, price, size, extra) => env(seq, ms, 'trade', { source_at_ms: ms, price, volume_float: size, is_ask_tick: true, aggregate_exchange_order_id: 'A', exchange_order_id: 'B' }, extra);
const segment = (seq, t, price) => [
  env(seq, t, 'segment_start', { segment: 1 }),
  env(seq + 1, t, 'checkpoint', { book_known: true, book: { 'bid:0': lv(price, 2), 'ask:0': lv(price + 0.25, 3) } }),
  trade(seq + 2, t + 100, price, 5),
  env(seq + 3, t + 2500, 'depth_diff', { upsert: { 'bid:0': lv(price, 9) }, deleted: [] }),
].join('\n') + '\n';

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-backfill-'));
  const p = (...x) => path.join(dir, ...x);
  const events = p('probe', 'events', 'NQZ6-ab12'), extracted = p('extracted', 'NQZ6-ab12');
  fs.mkdirSync(events, { recursive: true }); fs.mkdirSync(extracted, { recursive: true });
  fs.writeFileSync(p('contracts.json'), JSON.stringify({ active: { NQ: 'NQZ6' } }));
  const db = openDb({ file: p('data', 'gravity.db') }), writer = new BackgroundWriter(db);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const vars = {
    ...process.env, GC_DATA_DIR: p('data'), GC_PROBE_DIR: p('probe'), GC_CONTRACTS_FILE: p('contracts.json'), GC_TRADES_DB: p('trades.db'),
    GC_EXTRACTED_TRADES: p('extracted'), GC_ARCHIVE_DIR: p('none'), GC_BACKFILL_CPU: '1', GC_DHAN_ENABLED: '0',
  };
  /** One full pass; resolves with the final status, every status seen, and the write requests made. */
  const run = (reject = () => null) => new Promise((resolve, fail) => {
    const child = fork(SCRIPT, { env: vars, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const phases = [], ops = [];
    let last = null;
    const timer = setTimeout(() => { child.kill('SIGKILL'); fail(new Error(`backfill stuck in ${last?.phase}`)); }, 60000);
    child.on('message', (m) => {
      if (m.type === 'storeRequest') {
        ops.push(m);
        let reply;
        try { const e = reject(m); if (e) throw new Error(e); reply = { data: writer.apply(m.op, m.args) }; } catch (e) { reply = { error: e.message }; }
        child.send({ type: 'storeResult', id: m.id, ...reply });
      } else if (m.type === 'backfill') {
        last = m.data;
        if (phases.at(-1) !== last.phase) phases.push(last.phase);
        if (last.phase === 'idle') child.kill();
      }
    });
    child.on('exit', (code) => { clearTimeout(timer); if (last?.phase === 'idle') resolve({ state: last, phases, ops }); else fail(new Error(`backfill exited early (${code})`)); });
  });
  const rows = (sql, ...a) => db.prepare(sql).all(...a).map((r) => Object.values(r));
  const done = () => rows('SELECT path FROM files WHERE done=1').map(([f]) => path.basename(f)).sort();
  return { p, events, extracted, db, run, rows, done, vars };
}
const imports = (r) => r.ops.filter((m) => m.op !== 'retention').map((m) => m.op);

test('a pass imports closed segments and extracted trades, and a restart repeats nothing', async (t) => {
  const s = setup(t);
  const gz = `${DATE}-${SID}-000001.jsonl.gz`, xt = `${DATE}-${SID}-000002.trades`;
  fs.writeFileSync(path.join(s.events, gz), zlib.gzipSync(segment(1, T0, 100)));
  fs.writeFileSync(path.join(s.events, `${DATE}-${SID}-000009.jsonl`), segment(900, T0, 500)); // still being written: live ingest owns it
  fs.writeFileSync(path.join(s.extracted, xt), [trade(20, T0 + 60000, 101, 2), 'garbage', '{"type":"trade","data":{', trade(21, T0 + 60001, 102, 3), trade(22, T0 + 60002, 1, 1, { replay: true })].join('\n') + '\n');
  fs.writeFileSync(path.join(s.extracted, `${xt}.done`), '');

  const first = await s.run();
  assert.deepEqual(s.rows('SELECT seq, price, size FROM trades ORDER BY seq'), [[3, 100, 5], [20, 101, 2], [21, 102, 3]]);
  assert.deepEqual(s.rows('SELECT o, h, l, c, v FROM min ORDER BY t'), [[100, 100, 100, 100, 5], [101, 102, 101, 102, 5]]);
  assert.equal(s.rows('SELECT 1 FROM heat WHERE sym=? AND m=?', 'NQZ6', T0).length, 1);
  assert.deepEqual(s.done(), [gz, xt].sort());
  assert.deepEqual([first.state.heat.segments, first.state.heat.done, first.state.heat.columns, first.state.heat.current], [1, 1, 3, null]);
  assert.deepEqual([first.state.extracted.files, first.state.extracted.done, first.state.extracted.imported], [1, 1, 2]);
  assert.deepEqual(first.phases.filter((x) => x !== 'starting'), ['retention', 'trades.db', 'extracted (recent)', 'heatmap', 'extracted', 'zst heatmap', 'idle']);

  const again = await s.run();
  assert.deepEqual(imports(again), []);
  assert.equal(again.state.heat.done, 1);
});

test('a truncated segment is reported and left unfinished; it completes once the file is whole', async (t) => {
  const s = setup(t);
  const bad = path.join(s.events, `${DATE}-${SID}-000001.jsonl.gz`), good = path.join(s.events, `${DATE}-${SID}-000002.jsonl.gz`);
  const whole = zlib.gzipSync(segment(1, T0, 100));
  fs.writeFileSync(bad, whole.subarray(0, whole.length - 20));
  fs.writeFileSync(good, zlib.gzipSync(segment(50, T0 + 600000, 110)));
  const first = await s.run();
  assert.deepEqual(s.done(), [path.basename(good)], 'one bad file does not stop the others');
  assert.ok(first.state.heat.error);
  assert.match(first.state.errors.join(), /000001/);
  fs.writeFileSync(bad, whole);
  await s.run();
  assert.equal(s.done().length, 2);
  assert.deepEqual(s.rows('SELECT seq FROM trades ORDER BY seq'), [[3], [52]]);
});

test('a refused write leaves the file unfinished, so the next pass imports it', async (t) => {
  const s = setup(t);
  const xt = `${DATE}-${SID}-000001.trades`;
  fs.writeFileSync(path.join(s.extracted, xt), trade(1, T0, 100, 1) + '\n');
  fs.writeFileSync(path.join(s.extracted, `${xt}.done`), '');
  const first = await s.run((m) => (m.op === 'trades' ? 'backfill writer unavailable; retry later' : null));
  assert.deepEqual(s.done(), []);
  assert.match(first.state.extracted.error, /unavailable/);
  await s.run();
  assert.deepEqual(s.done(), [xt]);
  assert.equal(s.rows('SELECT 1 FROM trades').length, 1);
});

test('extracted files still being written wait; idle ones are taken, including a last line without a newline', async (t) => {
  const s = setup(t);
  const fresh = `${DATE}-${SID}-000002.trades`, idle = `${DATE}-${SID}-000001.trades`;
  fs.writeFileSync(path.join(s.extracted, fresh), trade(10, T0, 100, 1) + '\n');
  fs.writeFileSync(path.join(s.extracted, idle), trade(1, T0, 100, 1) + '\n' + trade(2, T0 + 1, 101, 1));
  const old = new Date(Date.now() - 2 * HOUR);
  fs.utimesSync(path.join(s.extracted, idle), old, old);
  await s.run();
  assert.deepEqual(s.done(), [idle]);
  assert.deepEqual(s.rows('SELECT seq FROM trades ORDER BY seq'), [[1], [2]]);
});

test('a closed segment without a final newline keeps its last trade', async (t) => {
  const s = setup(t);
  fs.writeFileSync(path.join(s.events, `${DATE}-${SID}-000001.jsonl.gz`), zlib.gzipSync(segment(1, T0, 100) + trade(9, T0 + 3000, 101, 4)));
  await s.run();
  assert.deepEqual(s.rows('SELECT seq FROM trades ORDER BY seq'), [[3], [9]]);
});

test('the orderflow store is imported incrementally, skipping bad, foreign and expired rows', async (t) => {
  const s = setup(t);
  const src = new DatabaseSync(s.p('trades.db'));
  t.after(() => src.close());
  src.exec('CREATE TABLE trades(contract TEXT, ts INTEGER, price REAL, vol REAL, buy INTEGER, oid TEXT, agg TEXT, session TEXT, seq INTEGER)');
  const add = src.prepare('INSERT INTO trades VALUES(?,?,?,?,?,?,?,?,?)');
  add.run('NQZ6', T0 + 5, 100, 2, 1, 'o', 'a', SID, 1);
  add.run('NQZ6', T0, 101, 3, 0, null, null, SID, 2);
  add.run('NQZ6', T0, 0, 3, 0, null, null, SID, 3);
  add.run('ZZZ9', T0, 100, 3, 0, null, null, SID, 4);
  add.run('NQZ6', T0 - 60 * 24 * HOUR, 100, 3, 0, null, null, SID, 5);
  const first = await s.run();
  assert.deepEqual(s.rows('SELECT seq, side, agg FROM trades ORDER BY seq'), [[1, 1, 'a'], [2, -1, null]]);
  assert.deepEqual([first.state.tradesDb.imported, first.state.tradesDb.lastRowid], [2, 5]);
  add.run('NQZ6', T0 + 9, 102, 1, 1, null, null, SID, 6);
  const second = await s.run();
  assert.deepEqual(second.ops.filter((m) => m.op === 'trades').map((m) => m.args.rows.map((r) => r[8])), [[6]]);
  assert.equal(second.state.tradesDb.lastRowid, 6);
});

test('retention removes data older than the window and reports the count', async (t) => {
  const s = setup(t);
  const w = new BackgroundWriter(s.db);
  w.apply('trades', { rows: [['NQZ6', T0 - 30 * 24 * HOUR, 100, 1, 1, null, null, SID, 1], ['NQZ6', T0, 100, 1, 1, null, null, SID, 2]] });
  const { state } = await s.run();
  assert.deepEqual(s.rows('SELECT seq FROM trades'), [[2]]);
  assert.equal(state.retention.deleted, 3); // the trade with its second and minute bars
});

test('live follower skips a cut gzip, then backfill recovers the repaired segment exactly once', async (t) => {
  const s = setup(t);
  const bad = path.join(s.events, `${DATE}-${SID}-000001.jsonl.gz`);
  const good = path.join(s.events, `${DATE}-${SID}-000002.jsonl.gz`);
  const whole = zlib.gzipSync(segment(1, T0, 100) + trade(5, T0 + 3000, 100, 2) + '\n');
  fs.writeFileSync(bad, whole.subarray(0, whole.length >> 1));
  fs.writeFileSync(s.p('probe', 'NQZ6-ab12.json'), '{}');
  const worker = new Worker(new URL('../src/ingest-worker.js', import.meta.url), { env: s.vars, stderr: true });
  try {
    const aborted = AbortSignal.timeout(10000);
    for await (const [m] of on(worker, 'message', { signal: aborted })) {
      if (m.type !== 'status' || !m.data.errors.some(e => e.includes(bad))) continue;
      fs.writeFileSync(good, zlib.gzipSync(segment(50, T0 + 60000, 110)));
      break;
    }
    while (!s.done().includes(path.basename(good))) await sleep(25, null, { signal: aborted });
    assert.deepEqual(s.done(), [path.basename(good)]);
  } finally {
    await worker.terminate();
  }
  fs.writeFileSync(bad, whole);
  await s.run();
  assert.deepEqual(s.done(), [bad, good].map(f => path.basename(f)));
  assert.deepEqual(s.rows('SELECT count(*), sum(size) FROM trades'), [[3, 12]]);
});
