import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { openDb, kvGet } from '../src/db.js';

test('server relays backfill through ingest and serves committed history', { timeout: 15000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-server-'));
  fs.mkdirSync(path.join(dir, 'probe', 'events'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'contracts.json'), JSON.stringify({ active: { NQ: 'NQZ6' } }));
  const src = new DatabaseSync(path.join(dir, 'source.db'));
  src.exec('CREATE TABLE trades(contract TEXT, ts INTEGER, price REAL, vol INTEGER, buy INTEGER, oid TEXT, agg TEXT, session TEXT, seq INTEGER)');
  const ts = Date.now() - 10000;
  const insert = src.prepare('INSERT INTO trades VALUES(?,?,?,?,?,?,?,?,?)');
  for (let i = 0; i < 503; i++) insert.run('NQZ6', ts + i, 100, 2, 1, '9007199254740995', null, 'fixture', i);
  src.close();
  const child = spawn(process.execPath, ['src/server.js'], { cwd: new URL('..', import.meta.url), env: {
    ...process.env, GC_PORT: '0', GC_DATA_DIR: dir, GC_PROBE_DIR: path.join(dir, 'probe'),
    GC_CONTRACTS_FILE: path.join(dir, 'contracts.json'), GC_TRADES_DB: path.join(dir, 'source.db'),
    GC_EXTRACTED_TRADES: path.join(dir, 'empty'), GC_BACKFILL: '1',
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', b => logs += b); child.stderr.on('data', b => logs += b);
  t.after(async () => { const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited; fs.rmSync(dir, { recursive: true, force: true }); });
  let port;
  for (let i = 0; i < 150; i++) {
    port = /Gravity Chart on http:\/\/[^:]+:(\d+)/i.exec(logs)?.[1];
    if (port && +port) break;
    if (child.exitCode !== null) throw new Error(logs);
    await new Promise(r => setTimeout(r, 20));
  }
  assert.ok(+port, logs);
  const reader = openDb({ file: path.join(dir, 'gravity.db'), readOnly: true });
  t.after(() => reader.close());
  for (let i = 0; i < 200 && kvGet(reader, 'tradesdb.rowid', 0) !== 503; i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(kvGet(reader, 'tradesdb.rowid', 0), 503, logs);
  assert.equal(reader.prepare('SELECT count(*) AS n, sum(size) AS v FROM trades').get().v, 1006);
  const response = await fetch(`http://127.0.0.1:${port}/api/trades?symbol=NQZ6&from=${ts - 1}&to=${ts + 1000}&limit=1000`);
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.trades.length, 503);

  // History bodies carry a strong ETag; an open range must be revalidated and answers 304 when unchanged.
  const etag = response.headers.get('etag');
  assert.match(etag, /^"[A-Za-z0-9_-]{27}"$/);
  assert.equal(response.headers.get('cache-control'), 'no-cache');
  const again = await fetch(`http://127.0.0.1:${port}/api/trades?symbol=NQZ6&from=${ts - 1}&to=${ts + 1000}&limit=1000`, { headers: { 'If-None-Match': etag } });
  assert.equal(again.status, 304);
  // A closed range (explicit `to` older than 5 min) may be cached by the browser.
  const closed = await fetch(`http://127.0.0.1:${port}/api/bars?symbol=NQ&tf=60&to=${ts - 6 * 60e3}`);
  assert.equal(closed.status, 200);
  assert.equal(closed.headers.get('cache-control'), 'private, max-age=300');

  // /api/init: one gzip response with symbols, bars(fp=1), profile, big trades and a heatmap slice.
  const init = await fetch(`http://127.0.0.1:${port}/api/init?symbol=NQ&tf=60&limit=10`, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(init.status, 200);
  assert.equal(init.headers.get('content-encoding'), 'gzip');
  assert.equal(init.headers.get('cache-control'), 'no-cache');
  assert.equal(init.headers.get('etag'), null);
  const body = await init.json();
  assert.deepEqual(Object.keys(body), ['serverTime', 'symbols', 'symbol', 'tick', 'tf', 'bars', 'profile', 'bigtrades', 'heatmap']);
  assert.equal(body.symbol, 'NQZ6');
  assert.equal(body.symbols[0].symbol, 'NQZ6');
  assert.equal(body.bars.tf, 60);
  assert.ok(body.bars.bars.length >= 1 && body.bars.bars.every((b) => Array.isArray(b.fp)));
  assert.equal(body.bars.bars.reduce((s, b) => s + b.v, 0), 1006);
  assert.equal(body.profile.total, 1006);
  assert.ok(body.profile.from <= ts && body.profile.to >= ts + 502);
  // Fixture fills have no aggressor id and are 1 ms apart: rule 2 merges same side+price while t - first <= 100 ms.
  assert.deepEqual(body.bigtrades.trades.map((x) => [x[2], x[4], x[5]]), [[202, 101, null], [202, 101, null], [202, 101, null], [202, 101, null], [198, 99, null]]);
  assert.equal(body.bigtrades.min, 1);
  assert.equal(body.heatmap.res, 1000);
  assert.ok(Array.isArray(body.heatmap.cols));
  assert.equal(body.heatmap.to - body.heatmap.from, 300_000);
  assert.ok(!logs.includes('database is locked'), logs);
});
