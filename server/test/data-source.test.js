// The steps in docs/DATA-SOURCES.md, run as written: an outside program appends events, the server charts them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';

test('events written by another program reach the chart, live', { timeout: 30000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-source-'));
  const folder = path.join(dir, 'probe', 'events', 'NQH7-a1');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(dir, 'contracts.json'), JSON.stringify({ active: { NQ: 'NQH7' } }));
  const session = randomUUID(), file = path.join(folder, `${new Date().toISOString().slice(0, 10)}-${session}-000001.jsonl`);
  let seq = 0;
  const write = (type, data) => fs.appendFileSync(file, JSON.stringify({ seq: ++seq, session, received_at_ms: Date.now(), type, data }) + '\n');
  const level = (is_ask, price, size, id) => ({ is_ask, price, size, order_count_reported: 1, orders: [{ exchange_order_id: id, quantity: size }] });
  const trade = (volume_float, is_ask_tick, agg) => write('trade', { source_at_ms: Date.now(), price: is_ask_tick ? 21000.25 : 21000, volume_float,
    bid_price: 21000, ask_price: 21000.25, is_ask_tick, exchange_order_id: is_ask_tick ? '12' : '11', aggregate_exchange_order_id: agg });
  write('checkpoint', { book: { 'bid:0': level(false, 21000, 5, '11'), 'ask:0': level(true, 21000.25, 9, '12') } });

  const child = spawn(process.execPath, ['src/server.js'], { cwd: new URL('..', import.meta.url), env: {
    ...process.env, GC_PORT: '0', GC_DATA_DIR: dir, GC_PROBE_DIR: path.join(dir, 'probe'), GC_CONTRACTS_FILE: path.join(dir, 'contracts.json'),
    GC_TRADES_DB: path.join(dir, 'none.db'), GC_EXTRACTED_TRADES: path.join(dir, 'none'), GC_ARCHIVE_DIR: path.join(dir, 'none'),
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', b => logs += b); child.stderr.on('data', b => logs += b);
  t.after(async () => { const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited; fs.rmSync(dir, { recursive: true, force: true }); });
  const until = async (what, fn) => { for (let i = 0; i < 400; i++) { const v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 30)); } throw new Error(`${what}\n${logs}`); };
  const port = await until('server did not start', () => +/Gravity Chart on http:\/\/[^:]+:(\d+)/i.exec(logs)?.[1]);
  const get = async url => { const r = await fetch(`http://127.0.0.1:${port}${url}`); return r.ok ? r.json() : null; };

  const book = await until('no book', async () => { const b = await get('/api/book?symbol=NQ&orders=1'); return b?.bids?.length && b; });
  assert.equal(book.symbol, 'NQH7');
  assert.deepEqual([book.bids[0][0], book.bids[0][1], book.asks[0][0], book.asks[0][1]], [84000, 5, 84001, 9]);

  trade(2, true, '90'); trade(3, false, '91'); // appended while the server is running
  const bars = await until('no live trades', async () => { const b = await get('/api/bars?symbol=NQ&tf=86400&fp=1'); return b?.bars?.reduce((n, x) => n + x.v, 0) === 5 && b.bars; });
  assert.deepEqual([bars.at(-1).bv, bars.at(-1).sv], [2, 3]);
});
