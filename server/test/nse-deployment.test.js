import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { CONFIG } from '../src/config.js';
import { DhanConnectionManager } from '../src/dhan.js';

const eq = { id: 'EQ:SBIN', kind: 'EQ', underlying: 'SBIN', segment: 'NSE_EQ', securityId: '3045', tick: .05, lotSize: 1, name: 'State Bank' };
const fut = { ...eq, id: 'FUT:SBIN', kind: 'FUT', segment: 'NSE_FNO', securityId: '999', expiry: '2099-12-31', lotSize: 750 };

test('cash-only universe removes stock-futures subscriptions while preserving the Nifty future', () => {
  const previous = CONFIG.dhanCashOnly;
  const manager = new DhanConnectionManager({});
  manager.rebuild = () => {};
  try {
    manager.addInstrument({ symbol: 'NIFTYZ6', segment: 'NSE_FNO', securityId: '123', lotSize: 65, tick: .1 });
    manager.addInstrument(fut);
    CONFIG.dhanCashOnly = true;
    manager.applyUniverse({ instruments: [eq, fut] });
    assert.deepEqual([...manager.states.keys()].sort(), ['EQ:SBIN', 'NIFTYZ6']);
    assert.deepEqual(manager.watchlist().map(row => row.id), ['EQ:SBIN']);
  } finally { CONFIG.dhanCashOnly = previous; manager.stop(); }
});

test('NSE deployment serves runtime scope and excludes stock futures from the real symbol API without broker access', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'gravity-nse-deployment-'));
  mkdirSync(join(dir, 'empty'));
  writeFileSync(join(dir, 'universe.json'), JSON.stringify({ instruments: [eq, fut] }));
  const root = resolve(import.meta.dirname, '../..');
  const child = spawn(process.execPath, ['server/src/server.js'], { cwd: root, env: {
    ...process.env, GC_PORT: '0', GC_HOST: '127.0.0.1', GC_DATA_DIR: join(dir, 'data'),
    GC_PROBE_DIR: join(dir, 'empty'), GC_CONTRACTS_FILE: join(dir, 'none.json'),
    GC_DHAN_ENABLED: '0', GC_DHAN_CASH_ONLY: '1', GC_MARKET_SCOPE: 'nse',
    GC_DHAN_UNIVERSE_FILE: join(dir, 'universe.json'), GC_DHAN_UPSTREAM: '', GC_BACKFILL: '0',
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', b => { output += b; });
  child.stderr.on('data', b => { output += b; });
  t.after(async () => {
    if (child.exitCode === null) {
      const exit = once(child, 'exit'); child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      await exit; clearTimeout(timer);
    }
    rmSync(dir, { recursive: true, force: true });
  });
  let port;
  for (let i = 0; i < 150; i++) {
    port = /Gravity Chart on http:\/\/127\.0\.0\.1:(\d+)/.exec(output)?.[1];
    if (port || child.exitCode !== null) break;
    await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(port, output);
  const base = `http://127.0.0.1:${port}`;
  const response = await fetch(base);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /dataset\.marketScope="nse"/);
  assert.equal(Number(response.headers.get('content-length')), Buffer.byteLength(html));
  const head = await fetch(base, { method: 'HEAD' });
  assert.equal(head.headers.get('etag'), response.headers.get('etag'));
  assert.equal(await head.text(), '');
  const symbols = await fetch(base + '/api/symbols').then(r => r.json());
  assert.deepEqual(symbols.map(s => s.root), ['EQ:SBIN']);
  const denied = await fetch(base + '/api/bars?symbol=FUT%3ASBIN&tf=300');
  assert.equal(denied.status, 404);
});
