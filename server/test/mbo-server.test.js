import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { MboStore } from '../src/mbo/store.js';
import { MboHub } from '../src/mbo/hub.js';
import { EventEmitter } from 'node:events';
import { MarketGateway } from '../src/market-gateway.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 30000) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) assert.fail(`timed out: ${what}`); await wait(25); } }

test('store: round trip, fuller record wins, overlap, filters, retention', () => {
  const s = new MboStore(':memory:', { retentionMs: 1000, maxRows: 3 });
  const ice = (size, over = {}) => ({ k: 'iceberg', id: 'I:1', t: 100, t2: 100 + size, side: -1, pt: 401, status: 'confirmed', refills: 2, shown: 5, size, hidden: size - 5, conf: 0.85, active: true, oid: '9007199254740995', ...over });
  s.event('NQZ6', ice(20)); s.event('NQZ6', ice(12));   // a replay from mid-way knows less
  s.event('NQZ6', { k: 'reset', id: 'R:1', t: 50, t2: 50, reason: 'gap' });
  s.event('EQ:SBIN', { k: 'sweep', id: 'B:1', t: 60, t2: 61, side: 1, pt: 1, pt2: 3, prices: 3, size: 9, fills: 3, agg: null, estimate: true });
  s.flush({ 'follow:NQZ6': { seg: 3 } });
  assert.deepEqual(s.events({ sym: 'NQZ6', from: 110, to: 200 }), { truncated: false, events: [ice(20)] });
  assert.equal(s.events({ sym: 'NQZ6', from: 0, to: 200, minConf: 0.9 }).events.length, 1, 'confidence filters icebergs only');
  assert.equal(s.events({ sym: 'NQZ6', from: 0, to: 200, kinds: ['reset'] }).events[0].reason, 'gap');
  assert.deepEqual(s.events({ sym: 'NQZ6', from: 0, to: 200, limit: 1 }).truncated, true);
  assert.equal(s.events({ sym: 'EQ:SBIN', from: 0, to: 200 }).events[0].estimate, true);
  assert.deepEqual(s.kv('follow:NQZ6'), { seg: 3 });
  s.flow('NQZ6', { t: 0, b: [[400, 5, 1]], a: [[401, 2, 0]] }, false); s.flow('NQZ6', { t: 10000, b: [[400, 1, 1], [399, 7, 0]], a: [] }, false); s.flush();
  assert.deepEqual(s.flowHistory({ sym: 'NQZ6', from: 0, to: 20000, resMs: 20000 }), [{ t: 0, b: [[400, 6, 2], [399, 7, 0]], a: [[401, 2, 0]] }]);
  for (let i = 0; i < 6; i++) s.event('GCZ6', { k: 'reset', id: `R:${i}`, t: 5000 + i, t2: 5000 + i, reason: 'gap' });
  s.flush();
  while (s.retain(5500));
  assert.deepEqual(s.events({ sym: 'GCZ6', from: 0, to: 9999 }).events.map((e) => e.t), [5003, 5004, 5005]);
  assert.equal(s.events({ sym: 'NQZ6', from: 0, to: 9999 }).events.length, 0);
  s.close();
});

test('hub: a crashing or silent engine thread ends in 503 answers and skipped copies, never an exception', async (t) => {
  const file = (code) => new URL(`data:text/javascript,${encodeURIComponent(code)}`);
  const crash = new MboHub({ workerFile: file('setTimeout(()=>{throw new Error("boom")},30)'), restartMs: 20 });
  crash.start(); t.after(() => crash.close());
  await assert.rejects(crash.query('state', {}), { status: 503 });
  await until(() => crash.restarts >= 2, 'restarts');
  const mute = new MboHub({ workerFile: file('import {parentPort} from "node:worker_threads";parentPort.on("message",m=>{if(m.type==="shutdown")process.exit(0)})'), timeoutMs: 50 });
  mute.start(); t.after(() => mute.close());
  await assert.rejects(mute.query('state', {}), /timed out/);
  for (let i = 0; i < 5100; i++) mute.feed('trades', 'EQ:SBIN', { rows: [] });
  assert.equal(mute.sent, 5000); assert.equal(mute.skippedTotal, 100);
  const off = new MboHub({ enabled: false }); off.start(); off.feed('book', 'X', {});
  await assert.rejects(off.query('state', {}), { status: 503 });
});

test('gateway: NSE order-by-order requests and frames pass through; CME ones stay local', async (t) => {
  const urls = [], sockets = [], frames = [];
  class Socket extends EventEmitter { constructor() { super(); this.readyState = 1; this.bufferedAmount = 0; this.sent = []; sockets.push(this); } send(x) { this.sent.push(JSON.parse(x)); } terminate() {} }
  const g = new MarketGateway({ upstream: 'http://127.0.0.1:9', Socket, fetcher: async (u) => { urls.push(u); return new Response('{"mode":"estimate"}', { status: 200 }); } });
  const r = g.attach((m) => frames.push(m), () => [], () => ({ symbols: [] })); t.after(() => g.close());
  assert.equal(await g.api(new URL('http://x/api/mbo/events?symbol=NQ'), []), null);
  assert.equal((await g.api(new URL('http://x/api/mbo/flow/history?symbol=NIFTY&res=60000'), [])).body.mode, 'estimate');
  assert.deepEqual(urls, ['http://127.0.0.1:9/api/mbo/flow/history?symbol=NIFTY&res=60000']);
  r.handle({ op: 'subscribe', symbol: 'NIFTY', channels: ['book', 'mbo'] });
  assert.deepEqual(sockets[0].sent.at(-1).channels, ['book', 'mbo']); assert.ok(!('mbo' in sockets[0].sent.at(-1)));
  r.handle({ op: 'subscribe', symbol: 'NIFTY', channels: ['mbo'], mbo: { kinds: ['large'] } });
  assert.deepEqual(sockets[0].sent.at(-1).mbo, { kinds: ['large'] });
  r.handle({ op: 'subscribe', symbol: 'NIFTY' });
  assert.deepEqual(sockets[0].sent.at(-1).channels, ['trades', 'book', 'heat']);
  sockets[0].emit('message', JSON.stringify({ ch: 'mbo', symbol: 'NIFTYZ6', full: true }));
  assert.equal(frames.at(-1).ch, 'mbo');
});

test('server: recorded lines become stored and live events; clients that do not ask see nothing new', { timeout: 180000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-mbo-')), events = path.join(dir, 'probe', 'events', 'NQZ6-ab12');
  fs.mkdirSync(events, { recursive: true });
  fs.writeFileSync(path.join(dir, 'contracts.json'), JSON.stringify({ active: { NQ: 'NQZ6' } }));
  const session = '11111111-2222-3333-4444-555555555555', file = path.join(events, `2026-12-30-${session}-000001.jsonl`);
  const lv = (price, q) => ({ price, size: Object.values(q).reduce((a, b) => a + b, 0), order_count_reported: Object.keys(q).length, orders: Object.entries(q).map(([id, quantity]) => ({ exchange_order_id: id, quantity })) });
  let seq = 0;
  const write = (type, data) => fs.appendFileSync(file, JSON.stringify({ event_schema: 1, session, seq: ++seq, received_at_ms: Date.now(), type, replay: false, data }) + '\n');
  const trade = (price, size, oid, agg) => write('trade', { source_at_ms: Date.now(), price, volume_float: size, is_ask_tick: true, exchange_order_id: oid, aggregate_exchange_order_id: agg });
  const alive = () => fs.writeFileSync(path.join(dir, 'probe', 'NQZ6-ab12.json'), JSON.stringify({ written_at_ms: Date.now(), event_recorder: { dropped_callbacks: 0 } }));
  alive();
  write('checkpoint', { book_known: true, book: { 'bid:0': lv(100, { B: 5 }), 'ask:0': lv(100.25, { A: 5 }), 'ask:1': lv(100.5, { C: 5 }), 'ask:2': lv(100.75, { D: 5 }) } });
  trade(100.25, 5, 'A', 'X1'); trade(100.25, 5, 'A', 'X2');
  const beat = setInterval(() => write('metrics', {}), 50);

  const env = { ...process.env, GC_PORT: '0', GC_DATA_DIR: dir, GC_PROBE_DIR: path.join(dir, 'probe'), GC_CONTRACTS_FILE: path.join(dir, 'contracts.json'), GC_BACKFILL: '0', GC_DHAN_ENABLED: '0' };
  const children = [];
  async function boot(extra = {}) {
    const child = spawn(process.execPath, ['src/server.js'], { cwd: new URL('..', import.meta.url), env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
    let logs = ''; child.stdout.on('data', (b) => { logs += b; }); child.stderr.on('data', (b) => { logs += b; });
    children.push(child);
    const port = await until(() => /Gravity Chart on http:\/\/[^:]+:(\d+)/.exec(logs)?.[1], 'server start');
    const get = async (p) => (await fetch(`http://127.0.0.1:${port}${p}`)).json();
    return { child, port, get, logs: () => logs, stop: async () => { const x = once(child, 'exit'); child.kill('SIGTERM'); await x; } };
  }
  t.after(async () => { clearInterval(beat); for (const c of children) if (c.exitCode === null && c.signalCode === null) { const x = once(c, 'exit'); c.kill('SIGKILL'); await x; } fs.rmSync(dir, { recursive: true, force: true }); });

  const a = await boot();
  const frames = (channels, opts = {}) => { const ws = new WebSocket(`ws://127.0.0.1:${a.port}/ws`), got = []; ws.on('message', (d) => got.push(JSON.parse(d))); ws.on('open', () => ws.send(JSON.stringify({ op: 'subscribe', symbol: 'NQ', ...(channels ? { channels } : {}), ...opts }))); t.after(() => ws.terminate()); return got; };
  const plain = frames(null), asked = frames(['mbo']), tools = frames(['mbo'], { mbo: { kinds: ['large'], queue: { levels: 2, place: { side: 1, pt: 398 } }, depth: { min: 50 }, liquidity: true, alerts: true } }), wrong = frames(['mbo'], { mbo: { kinds: ['bad'] } });
  const stored = await until(async () => { const r = await a.get('/api/mbo/events?symbol=NQ&kinds=iceberg&from=0'); return r.events?.length && r; }, 'iceberg stored');
  assert.deepEqual([stored.symbol, stored.mode, stored.events[0].status, stored.events[0].hidden, stored.events[0].oid], ['NQZ6', 'exact', 'confirmed', 5, 'A']);
  const first = await until(() => asked.find((f) => f.ch === 'mbo' && f.full), 'first frame');
  assert.deepEqual([first.mode, first.tools.flow.mode, first.symbol], ['exact', 'exact', 'NQZ6']);
  trade(100.25, 1, 'A', 'X3'); trade(100.5, 5, 'C', 'X3'); trade(100.75, 5, 'D', 'X3');
  await until(() => asked.some((f) => f.events?.some((e) => e.k === 'sweep' && e.agg === 'X3' && e.size === 11)), 'live sweep');
  const order = asked.flatMap((f) => f.events || []).find((e) => e.k === 'order' && e.agg === 'X3');
  assert.deepEqual([order.iceberg, order.ordinary], [1, 10]);
  await until(() => asked.some((f) => f.flow?.windows?.length === 3), 'live flow');

  write('depth_pdiff', { upsert: { 'bid@99.5': lv(99.5, { BIG: 75 }) }, deleted: [] });
  await until(() => tools.some((f) => f.events?.some((e) => e.k === 'large' && e.oid === 'BIG')), 'live large order');
  const large = await a.get('/api/mbo/large?symbol=NQ');
  assert.deepEqual([large.mode, large.orders.map((o) => [o.oid, o.left])], ['exact', [['BIG', 75]]]);
  assert.equal((await a.get('/api/mbo/large?symbol=NIFTY_SPOT')).mode, 'unavailable');
  assert.ok(!(await a.get('/api/mbo/events?symbol=NQ&from=0')).events.some((e) => e.k === 'large'), 'not in the default list');
  assert.equal((await a.get('/api/mbo/events?symbol=NQ&from=0&kinds=large')).events.length, 1);
  assert.ok(!asked.some((f) => f.events?.some((e) => e.k === 'large')), 'only for clients that named it');
  write('depth_pdiff', { upsert: { 'bid@99.5': lv(99.5, { BIG: 75, NEXT: 5 }) }, deleted: [] });
  const queued = await until(() => tools.find((f) => f.view === 'queue' && f.data.b.some((l) => l.pt === 398 && l.orders === 2)), 'live queue');
  assert.deepEqual([queued.args.levels, queued.data.b.map((l) => l.pt), queued.data.place.ok], [2, [400, 398], true]);
  const q1 = await a.get('/api/mbo/queue?symbol=NQ&pt=398&place=1,398');
  assert.deepEqual([q1.mode, q1.b[0].rows.map((r) => r.slice(0, 2)), q1.place.ahead], ['exact', [['BIG', 75], ['NEXT', 5]], 80]);
  assert.match((await a.get('/api/mbo/queue?symbol=NQ&place=3,398')).error, /side/);
  assert.ok(!asked.some((f) => f.view));
  assert.deepEqual([(await a.get('/api/mbo/strong?symbol=NQ')).mode, (await a.get('/api/mbo/strong?symbol=NQ')).levels], ['exact', []]);
  await until(() => tools.some((f) => f.view === 'depth' && f.data.b.some((r) => r[0] === 398 && r[1] === 75)), 'live filtered depth');
  await until(() => tools.some((f) => f.view === 'liquidity' && f.data.bid > 0), 'live liquidity');
  trade(100, 1, 'B', 'X9');
  await until(() => tools.some((f) => f.view === 'alerts' && f.data.range), 'live alert inputs');
  const past = await until(async () => { const r = await a.get('/api/mbo/depth/history?symbol=NQ&min=50'); return r.cols.length > 1 && r; }, 'depth columns');
  assert.deepEqual([past.mode, past.recording, past.cols.at(-1).b, past.cols.at(-1).a], ['exact', true, [[398, 75]], []]);
  assert.ok((await a.get('/api/mbo/liquidity/history?symbol=NQ')).points.length > 0);
  assert.match((await a.get('/api/mbo/depth?symbol=NQ&min=5&max=1')).error, /below/);
  assert.match(wrong.find((f) => f.ch === 'error').error, /kinds/);

  await until(() => plain.some((f) => f.ch === 'trades'), 'plain trades');
  assert.ok(!plain.some((f) => f.ch === 'mbo'));
  assert.deepEqual(plain.find((f) => f.ch === 'subscribed').channels, ['trades', 'book', 'heat']);
  assert.ok(!('mbo' in (await a.get('/api/symbols'))[0]));
  assert.ok(!('mbo' in await a.get('/api/status')));
  assert.equal((await a.get('/api/symbols?caps=1'))[0].mbo.icebergs.mode, 'exact');
  assert.equal((await a.get('/api/mbo/capabilities?symbol=NQ')).tools.orders.mode, 'exact');
  const spot = await a.get('/api/mbo/events?symbol=NIFTY_SPOT');
  assert.deepEqual([spot.mode, spot.events], ['unavailable', []]); assert.match(spot.reason, /price only/);
  assert.match((await a.get('/api/mbo/events?symbol=NQ&kinds=bad')).error, /kinds/);
  assert.equal((await a.get('/api/mbo/settings?symbol=NQ')).settings.sweepMinPrices, 3);
  const status = await a.get('/api/mbo/status');
  assert.equal(status.symbols[0].ready, true); assert.deepEqual(status.errors, []);
  await wait(1200);
  await a.stop(); alive();

  const count = async (s) => (await s.get('/api/mbo/events?symbol=NQ&from=0&kinds=iceberg,sweep,order')).events;
  const b = await boot();                               // history survives, and reading the segment again adds nothing
  await until(async () => (await b.get('/api/mbo/status')).symbols?.[0]?.ready, 'ready again');
  await wait(1200);
  const again = await count(b);
  assert.deepEqual([again.filter((e) => e.k === 'iceberg').length, again.filter((e) => e.k === 'sweep').length], [1, 1]);
  assert.equal(new Set(again.map((e) => e.id)).size, again.length);
  assert.equal(again.find((e) => e.k === 'iceberg').size, 11);
  await b.stop(); alive();

  const c = await boot({ GC_MBO: '0' });
  const off = await c.get('/api/mbo/flow?symbol=NQ');
  assert.equal(off.mode, 'unavailable'); assert.match(off.reason, /switched off/);
  assert.equal((await fetch(`http://127.0.0.1:${c.port}/api/bars?symbol=NQ&tf=60`)).status, 200);
  await c.stop();
});
