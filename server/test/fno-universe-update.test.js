import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { CONFIG } from '../src/config.js';
import { checkUniverse, parseUniverse } from '../src/dhan-universe.js';
import { DhanConnectionManager } from '../src/dhan.js';
import { refreshRegistry, stockInstruments, universeInfo } from '../src/registry.js';
import { updateUniverse } from '../scripts/update-fno-universe.mjs';

const root = path.resolve(import.meta.dirname, '..');
const head = 'SEM_EXM_EXCH_ID,SEM_SEGMENT,SEM_SMST_SECURITY_ID,SEM_INSTRUMENT_NAME,SEM_TRADING_SYMBOL,SEM_EXPIRY_DATE,SEM_TICK_SIZE,SEM_LOT_UNITS,SEM_SERIES,SM_SYMBOL_NAME';
// Futures first, cash last, as a cut-off file would lose one side of the pairs.
const master = (count, from = 0) => {
  const names = Array.from({ length: count }, (_, n) => `STK${n + from}`);
  return [head, ...names.map((s, n) => `NSE,D,${9000 + n},FUTSTK,${s}-Dec2099-FUT,2099-12-29,5,100,,`),
    ...names.map((s, n) => `NSE,E,${1 + n},EQUITY,${s},,5,1,EQ,${s} Ltd`)].join('\n');
};
const quick = { delays: [1, 1], timeoutMs: 300, log: () => {} };

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-fno-'));
  const state = { hits: 0, reply: (req, res) => res.end(master(200)) };
  const server = http.createServer((req, res) => { state.hits++; state.reply(req, res); }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const file = path.join(dir, 'list', 'universe.json');
  const url = `http://127.0.0.1:${server.address().port}/master.csv`;
  const keepsGoodCopy = async (reason, options = {}) => {
    const before = fs.readFileSync(file, 'utf8');
    await assert.rejects(updateUniverse({ file, url, ...quick, ...options }), reason);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['universe.json']);
  };
  return { file, url, state, keepsGoodCopy };
}

test('update records source and time, and reports membership changes', async t => {
  const { file, url, state } = await setup(t);
  state.reply = (req, res) => { res.setHeader('Last-Modified', 'Wed, 30 Dec 2026 02:50:05 GMT'); res.end(master(200)); };
  assert.equal((await updateUniverse({ file, url, ...quick })).stocks, 200);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.instruments.length, 400);
  assert.equal(saved.source, url);
  assert.equal(saved.sourceModifiedAt, '2026-12-30T02:50:05.000Z');
  assert.ok(Math.abs(Date.now() - Date.parse(saved.generatedAt)) < 10000);
  state.reply = (req, res) => res.end(master(200, 5));
  const change = await updateUniverse({ file, url, ...quick });
  assert.deepEqual([change.added.length, change.removed.length], [5, 5]);
});

test('server errors, timeouts and dead networks retry, then keep the last good list', async t => {
  const { file, url, state, keepsGoodCopy } = await setup(t);
  state.reply = (req, res) => { if (state.hits < 3) { res.statusCode = 503; res.end(); } else res.end(master(200)); };
  await updateUniverse({ file, url, ...quick });
  assert.equal(state.hits, 3);
  state.reply = (req, res) => { res.statusCode = 503; res.end(); };
  await keepsGoodCopy(/after 3 attempts: HTTP 503/);
  state.reply = () => {};
  await keepsGoodCopy(/after 3 attempts/);
  const closed = http.createServer().listen(0, '127.0.0.1');
  await once(closed, 'listening');
  const { port } = closed.address();
  await new Promise(r => closed.close(r));
  await keepsGoodCopy(/after 3 attempts: ECONNREFUSED/, { url: `http://127.0.0.1:${port}/` });
});

test('truncated, empty and foreign bodies keep the last good list', async t => {
  const { file, url, state, keepsGoodCopy } = await setup(t);
  await updateUniverse({ file, url, ...quick });
  const full = master(200);
  // Connection cut before the declared length.
  state.reply = (req, res) => { res.setHeader('Content-Length', full.length); res.write(full.slice(0, 5000)); setTimeout(() => res.destroy(), 20); };
  await keepsGoodCopy(/after 3 attempts/);
  // A complete response whose content is cut: some cash rows are missing.
  state.reply = (req, res) => res.end(full.split('\n').slice(0, 1 + 200 + 180).join('\n'));
  await keepsGoodCopy(/no cash instrument/);
  state.reply = (req, res) => res.end(full.split('\n').slice(0, 100).join('\n'));
  await keepsGoodCopy(/No matched/);
  for (const body of ['', '<html>maintenance</html>\n']) {
    state.reply = (req, res) => res.end(body);
    await keepsGoodCopy(/lacks/);
  }
});

test('large drops are refused unless allowed, and a tiny list is always refused', async t => {
  const { file, url, state, keepsGoodCopy } = await setup(t);
  await updateUniverse({ file, url, ...quick });
  state.reply = (req, res) => res.end(master(170));
  await keepsGoodCopy(/30 of 200 stocks disappeared/);
  assert.equal((await updateUniverse({ file, url, allowDrop: true, ...quick })).stocks, 170);
  state.reply = (req, res) => res.end(master(40));
  await keepsGoodCopy(/only 40 stocks/, { allowDrop: true });
});

test('required fields are checked', () => {
  const data = parseUniverse(master(200));
  data.instruments[0].lotSize = NaN;
  assert.throws(() => checkUniverse(data, null), /1 instruments lack required fields/);
});

test('command exits 0 on success and 1 on failure', async t => {
  const { file, url, state } = await setup(t);
  const run = async () => {
    const child = spawn(process.execPath, ['scripts/update-fno-universe.mjs', '--output', file, '--url', url], { cwd: root });
    let text = ''; child.stdout.on('data', b => { text += b; }); child.stderr.on('data', b => { text += b; });
    const [code] = await once(child, 'close'); return { code, text };
  };
  const ok = await run();
  assert.equal(ok.code, 0, ok.text); assert.match(ok.text, /200 stocks/);
  state.reply = (req, res) => res.end(master(100));
  const failed = await run();
  assert.equal(failed.code, 1); assert.match(failed.text, /last good copy kept: only 100 stocks/);
});

test('a running registry picks up a refreshed file on its own without broker subscriptions', async t => {
  const { file, url, state } = await setup(t), prior = CONFIG.dhanUniverseFile;
  const manager = new DhanConnectionManager({});
  t.after(() => { manager.stop(); CONFIG.dhanUniverseFile = prior; refreshRegistry(true); });
  CONFIG.dhanUniverseFile = file; refreshRegistry(true);
  assert.deepEqual(universeInfo(), { stocks: 0, updatedAt: null, source: null });
  await updateUniverse({ file, url, ...quick });
  await new Promise(r => setTimeout(r, 2100));
  assert.equal(stockInstruments().filter(i => i.kind === 'EQ').length, 200);
  state.reply = (req, res) => res.end(master(201));
  await updateUniverse({ file, url, ...quick });
  await new Promise(r => setTimeout(r, 2100));
  assert.equal(universeInfo().stocks, 201);
  assert.equal(universeInfo().source, url);
  assert.deepEqual([manager.states.size, manager.sockets.size], [0, 0], 'list membership alone never subscribes');
});

test('the timer runs daily before the NSE open in Indian time', () => {
  const timer = fs.readFileSync(path.join(root, 'systemd/gravity-fno-universe.timer'), 'utf8');
  const [, h, m] = /^OnCalendar=\*-\*-\* (\d\d):(\d\d):00 Asia\/Kolkata$/m.exec(timer);
  assert.ok(+h * 60 + +m < 9 * 60 + 15);
  assert.match(timer, /^Persistent=true$/m);
});
