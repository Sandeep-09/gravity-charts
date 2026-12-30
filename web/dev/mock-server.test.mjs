import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { watchlistRows } from './mock-watchlist.mjs';
import { AGENTS_OFFLINE_MESSAGE, handleAgentsRequest } from './mock-agents.mjs';
import {
  resolveMboSymbol,
  mboCapabilities,
  mboEvents,
  mboFlow,
  mboFlowHistory,
  mboSettings,
  mboInitialFrame,
  mboLiveEvents,
} from './mock-mbo.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = join(HERE, 'mock-server.mjs');
const DAY = 86400000;

// Fake markets for pure unit tests (matches NQ/GC contract metadata).
const fakeMarkets = {
  NQ: { root: 'NQ', symbol: 'NQZ6', exchange: 'CME', tick: 0.25, decimals: 2, priceAt: () => 120000 },
  GC: { root: 'GC', symbol: 'GCZ6', exchange: 'COMEX', tick: 0.1, decimals: 1, priceAt: () => 41250 },
};
const fakeCmeSessionStart = ts => Math.floor(ts / DAY) * DAY - 2 * 3600000;

// ---------------------------------------------------------------- pure unit tests
test('watchlist: deterministic EQ rows match client contract and hand-worked math', () => {
  const t = 1792654000000;
  const rows = watchlistRows(t);
  assert.ok(rows.length >= 5);
  assert.deepEqual(rows, watchlistRows(t));
  for (const r of rows) {
    assert.equal(r.kind, 'EQ');
    assert.match(r.id, /^EQ:[^\s:]+$/);
    assert.equal(r.ts, t);
    assert.equal(r.flowCoverage, 'estimated');
  }
  const rel = rows.find(r => r.id === 'EQ:RELIANCE');
  assert.ok(rel);
  assert.equal(rel.chg, 22.75); // 2968.25 - 2945.50
  assert.equal(rel.chgPct, 0.77); // 22.75 / 2945.50 * 100 = 0.7723...
});

test('agents: known routes return proxy offline 503, wrong method 405, unknown 404', () => {
  for (const path of ['providers', 'jobs', 'extensions']) {
    const r = handleAgentsRequest(path, 'GET');
    assert.equal(r.status, 503);
    assert.equal(r.body.offline, true);
    assert.equal(r.body.error, AGENTS_OFFLINE_MESSAGE);
    assert.deepEqual(r.body[path], []);
    assert.equal(handleAgentsRequest(path, 'POST').status, path === 'jobs' ? 503 : 405);
  }
  for (const path of ['jobs', 'jobs/j1/cancel', 'jobs/j1/retry', 'jobs/j1/activate', 'extensions/ext1/rollback']) {
    const r = handleAgentsRequest(path, 'POST');
    assert.equal(r.status, 503);
    assert.equal(r.body.offline, true);
    assert.equal(r.body.error, AGENTS_OFFLINE_MESSAGE);
    assert.equal(handleAgentsRequest(path, 'GET').status, path === 'jobs' ? 503 : 405);
  }
  assert.equal(handleAgentsRequest('unknown', 'GET').status, 404);
  assert.equal(handleAgentsRequest('jobs/j1/delete', 'POST').status, 404);
});

test('mbo capabilities: NQ/GC exact, NSE futures/stocks estimate, index/unknown unavailable', () => {
  for (const s of ['NQ', 'NQZ6', 'gc', 'GCZ6']) {
    const cap = mboCapabilities(resolveMboSymbol(s, fakeMarkets));
    assert.equal(cap.mode, 'exact', s);
    for (const k of ['icebergs', 'sweeps', 'flow', 'orders']) assert.equal(cap.tools[k].mode, 'exact', `${s}.${k}`);
  }
  for (const s of ['NIFTY', 'NIFTYV6', 'BANKNIFTY', 'FINNIFTY', 'FUT:SBIN', 'EQ:M&M', 'eq:reliance']) {
    const cap = mboCapabilities(resolveMboSymbol(s, fakeMarkets));
    assert.equal(cap.mode, 'estimate', s);
    for (const k of ['icebergs', 'sweeps', 'flow']) assert.equal(cap.tools[k].mode, 'estimate', `${s}.${k}`);
    assert.equal(cap.tools.orders.mode, 'unavailable', `${s}.orders`);
    assert.ok(cap.tools.orders.reason.length > 0);
  }
  for (const s of ['NIFTY_SPOT', 'BANKNIFTY_SPOT', 'SENSEX', 'INDIAVIX', 'DOES_NOT_EXIST']) {
    const cap = mboCapabilities(resolveMboSymbol(s, fakeMarkets));
    assert.equal(cap.mode, 'unavailable', s);
    for (const k of ['icebergs', 'sweeps', 'flow', 'orders']) {
      assert.equal(cap.tools[k].mode, 'unavailable', `${s}.${k}`);
      assert.ok(cap.tools[k].reason.length > 0);
    }
  }
});

test('mbo events: deterministic, filtered properly, oldest-first newest-limit truncation, strict field invariants', () => {
  const nq = resolveMboSymbol('NQ', fakeMarkets);
  const nifty = resolveMboSymbol('NIFTY', fakeMarkets);
  const spot = resolveMboSymbol('NIFTY_SPOT', fakeMarkets);
  const from = Date.UTC(2026, 9, 21, 12, 0, 0);
  const to = from + 60 * 60000;

  // Deterministic across repeated calls
  const a = mboEvents(nq, { from: String(from), to: String(to) }, to, fakeCmeSessionStart);
  const b = mboEvents(nq, { from: String(from), to: String(to) }, to, fakeCmeSessionStart);
  assert.deepEqual(a, b);
  assert.equal(a.symbol, 'NQZ6');
  assert.equal(a.mode, 'exact');
  assert.equal(a.truncated, false);
  // Default kinds exclude `life`
  assert.ok(a.events.length > 0);
  assert.ok(!a.events.some(e => e.k === 'life'));

  // All kinds requested on exact symbol
  const all = mboEvents(nq, { from: String(from), to: String(to), kinds: 'iceberg,sweep,order,life,reset' }, to, fakeCmeSessionStart);
  for (const k of ['iceberg', 'sweep', 'order', 'life', 'reset']) {
    assert.ok(all.events.some(e => e.k === k), `expected kind ${k}`);
  }
  for (let i = 1; i < all.events.length; i++) {
    assert.ok(all.events[i].t >= all.events[i - 1].t, 'events must be oldest first');
  }
  for (const ev of all.events) {
    assert.ok(!('estimate' in ev), 'exact events must omit estimate');
    assert.equal(typeof ev.id, 'string');
    assert.ok(ev.t2 >= ev.t);
    if (ev.k === 'iceberg') {
      assert.ok(Number.isInteger(ev.pt));
      assert.ok(ev.hidden === ev.size - ev.shown);
      assert.ok(ev.conf >= 0 && ev.conf <= 1);
      if (ev.status === 'confirmed') assert.equal(typeof ev.oid, 'string');
      else assert.equal(ev.oid, null);
    } else if (ev.k === 'sweep') {
      assert.ok(Number.isInteger(ev.pt) && Number.isInteger(ev.pt2));
      assert.ok(ev.agg != null);
    } else if (ev.k === 'order') {
      assert.ok(Number.isInteger(ev.pt) && Number.isInteger(ev.pt2) && Number.isInteger(ev.vwapPt));
      assert.equal(ev.iceberg + ev.ordinary, ev.size);
      assert.ok(ev.hidden <= ev.iceberg);
    } else if (ev.k === 'life') {
      assert.ok(Number.isInteger(ev.pt));
      assert.equal(typeof ev.oid, 'string');
      assert.ok(ev.age === null || (Number.isInteger(ev.age) && ev.age >= 0));
    }
  }

  // minConf filters icebergs only
  const hiConf = mboEvents(nq, { from: String(from), to: String(to), kinds: 'iceberg,sweep,reset', minConf: '0.9' }, to, fakeCmeSessionStart);
  assert.ok(hiConf.events.some(e => e.k === 'sweep'));
  assert.ok(hiConf.events.some(e => e.k === 'reset'));
  assert.ok(hiConf.events.filter(e => e.k === 'iceberg').every(e => e.conf >= 0.9));

  // minSize filters sized events but keeps reset
  const bigOnly = mboEvents(nq, { from: String(from), to: String(to), kinds: 'iceberg,sweep,reset', minSize: '120' }, to, fakeCmeSessionStart);
  assert.ok(bigOnly.events.some(e => e.k === 'reset'));
  assert.ok(bigOnly.events.filter(e => e.k !== 'reset').every(e => e.size >= 120));

  // Truncation keeps the newest `limit` events in oldest-first order
  const trunc = mboEvents(nq, { from: String(from), to: String(to), limit: '5' }, to, fakeCmeSessionStart);
  assert.equal(trunc.truncated, true);
  assert.equal(trunc.events.length, 5);
  assert.deepEqual(trunc.events, a.events.slice(-5));

  // Limit 0 edge case
  const zero = mboEvents(nq, { from: String(from), to: String(to), limit: '0' }, to, fakeCmeSessionStart);
  assert.equal(zero.events.length, 0);
  assert.equal(zero.truncated, true);

  // Inverted range
  const empty = mboEvents(nq, { from: String(to), to: String(from) }, to, fakeCmeSessionStart);
  assert.deepEqual(empty.events, []);
  assert.equal(empty.truncated, false);

  // Estimate symbol: every event has estimate:true, no order events, agg is null on sweeps, oid is null on icebergs
  const est = mboEvents(nifty, { from: String(from), to: String(to), kinds: 'iceberg,sweep,order,life,reset' }, to, fakeCmeSessionStart);
  assert.equal(est.mode, 'estimate');
  assert.ok(est.events.length > 0);
  for (const ev of est.events) {
    assert.equal(ev.estimate, true);
    assert.notEqual(ev.k, 'order');
    if (ev.k === 'sweep') assert.equal(ev.agg, null);
    if (ev.k === 'iceberg') {
      assert.equal(ev.status, 'possible');
      assert.equal(ev.oid, null);
    }
    if (ev.k === 'life') assert.equal(ev.oid, null);
  }

  // Unavailable symbol
  const un = mboEvents(spot, { from: String(from), to: String(to) }, to, fakeCmeSessionStart);
  assert.equal(un.mode, 'unavailable');
  assert.ok(un.reason);
  assert.deepEqual(un.events, []);
});

test('mbo flow & flow/history: ordering, window monotonicity, res snapping, clipping, max 2000 cols', () => {
  const nq = resolveMboSymbol('NQ', fakeMarkets);
  const spot = resolveMboSymbol('NIFTY_SPOT', fakeMarkets);
  const now = Date.UTC(2026, 9, 21, 14, 0, 5, 432);

  const flow = mboFlow(nq, now);
  assert.deepEqual(flow, mboFlow(nq, now));
  assert.equal(flow.t, Date.UTC(2026, 9, 21, 14, 0, 5, 0));
  assert.deepEqual(flow.windows, [1000, 5000, 30000]);
  assert.equal(flow.b.length, 20);
  assert.equal(flow.a.length, 20);
  for (let i = 1; i < flow.b.length; i++) assert.ok(flow.b[i][0] < flow.b[i - 1][0], 'bids descending');
  for (let i = 1; i < flow.a.length; i++) assert.ok(flow.a[i][0] > flow.a[i - 1][0], 'asks ascending');
  for (const row of [...flow.b, ...flow.a]) {
    const [, a1, p1, a5, p5, a30, p30] = row;
    assert.ok(a1 >= 0 && a1 <= a5 && a5 <= a30);
    assert.ok(p1 >= 0 && p1 <= p5 && p5 <= p30);
  }

  const unFlow = mboFlow(spot, now);
  assert.equal(unFlow.mode, 'unavailable');
  assert.deepEqual(unFlow.b, []);
  assert.deepEqual(unFlow.a, []);

  // History res snapping + lo/hi clipping
  const hist = mboFlowHistory(nq, { from: String(now - 60000), to: String(now), res: '15000', lo: '119998', hi: '120003' }, now);
  assert.equal(hist.res, 20000);
  assert.ok(hist.cols.length > 0);
  for (const col of hist.cols) {
    for (const [pt] of [...col.b, ...col.a]) {
      assert.ok(pt >= 119998 && pt <= 120003);
    }
  }

  // Max 2000 columns
  const wide = mboFlowHistory(nq, { from: String(now - 5000 * 10000), to: String(now), res: '10000' }, now);
  assert.equal(wide.cols.length, 2000);

  // Settings & initial frames
  assert.equal(mboSettings(nq).orderMinSize, 50);
  assert.equal(mboSettings(resolveMboSymbol('NIFTY', fakeMarkets)).orderMinSize, null);
  assert.equal(mboSettings(spot).mode, 'unavailable');

  const unInit = mboInitialFrame(spot, now, fakeCmeSessionStart);
  assert.deepEqual(Object.keys(unInit).sort(), ['ch', 'mode', 'symbol', 'tools']);

  // Live iceberg in-place update uses identical id
  const ev0 = mboLiveEvents(nq, 0, now);
  const ev1 = mboLiveEvents(nq, 1, now + 200);
  assert.equal(ev0[0].k, 'iceberg');
  assert.equal(ev1[0].k, 'iceberg');
  assert.equal(ev0[0].id, ev1[0].id);
  assert.ok(ev1[0].refills > ev0[0].refills);
  assert.ok(ev1[0].size > ev0[0].size);
  assert.equal(ev0[0].active, true);
  assert.equal(mboLiveEvents(nq, 3, now + 600)[0].active, false);
});

// ---------------------------------------------------------------- integration helpers
async function startServer() {
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: { ...process.env, UPSTREAM: '', PORT: '0', DAYS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', d => { stderr += d.toString(); });
  const port = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error(`Server start timeout. stderr=${stderr}`)), 10000);
    child.stdout.on('data', d => {
      buf += d.toString();
      const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(buf);
      if (m) { clearTimeout(timer); resolve(Number(m[1])); }
    });
    child.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Server exited early (${code}). stderr=${stderr}`));
    });
  });
  const stop = () => new Promise(resolve => {
    if (child.exitCode != null) return resolve();
    child.once('exit', () => resolve());
    child.kill('SIGTERM');
  });
  return { child, port, stop };
}

function httpReq(port, path, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, raw: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

function parseJsonBody(res) {
  const buf = res.headers['content-encoding'] === 'gzip' ? gunzipSync(res.raw) : res.raw;
  return JSON.parse(buf.toString('utf8'));
}

function wsEncode(obj) {
  const payload = Buffer.from(JSON.stringify(obj));
  const mask = Buffer.from([0x12, 0x34, 0x56, 0x78]);
  let header;
  if (payload.length < 126) {
    header = Buffer.alloc(6);
    header[0] = 0x81;
    header[1] = 0x80 | payload.length;
    mask.copy(header, 2);
  } else {
    header = Buffer.alloc(8);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
    mask.copy(header, 4);
  }
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
  return Buffer.concat([header, masked]);
}

function parseWsFrame(b) {
  if (b.length < 2) return null;
  const op = b[0] & 15;
  let len = b[1] & 127;
  let off = 2;
  if (len === 126) { if (b.length < 4) return null; len = b.readUInt16BE(2); off = 4; }
  else if (len === 127) { if (b.length < 10) return null; len = Number(b.readBigUInt64BE(2)); off = 10; }
  if (b.length < off + len) return null;
  return { op, payload: b.subarray(off, off + len), len: off + len };
}

function connectWs(port) {
  return new Promise((resolve, reject) => {
    const key = Buffer.from('gravity-mock-test').toString('base64');
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/ws',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13',
      },
    });
    const expected = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    req.on('upgrade', (res, socket, head) => {
      assert.equal(res.headers['sec-websocket-accept'], expected);
      const frames = [];
      let buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
      socket.on('data', d => {
        buf = Buffer.concat([buf, d]);
        while (true) {
          const f = parseWsFrame(buf);
          if (!f) break;
          buf = buf.subarray(f.len);
          if (f.op === 1) frames.push(JSON.parse(f.payload.toString('utf8')));
        }
      });
      resolve({
        frames,
        send: obj => socket.write(wsEncode(obj)),
        close: () => { socket.destroy(); },
      });
    });
    req.on('error', reject);
    req.end();
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------------------------------------------------------------- end-to-end integration tests
test('mock-server HTTP and WS contract end-to-end', async t => {
  const srv = await startServer();
  t.after(async () => { await srv.stop(); });
  const { port } = srv;

  // 1. /api/symbols vs /api/symbols?caps=1
  const symRes = await httpReq(port, '/api/symbols');
  assert.equal(symRes.status, 200);
  const syms = parseJsonBody(symRes);
  assert.deepEqual(syms.map(s => s.symbol), ['NQZ6', 'GCZ6']);
  for (const s of syms) assert.ok(!('mbo' in s));

  const symCapsRes = await httpReq(port, '/api/symbols?caps=1');
  assert.equal(symCapsRes.status, 200);
  const symsCaps = parseJsonBody(symCapsRes);
  const nqCap = parseJsonBody(await httpReq(port, '/api/mbo/capabilities?symbol=NQ'));
  assert.deepEqual(symsCaps[0].mbo, nqCap.tools);
  assert.equal(symsCaps[0].mbo.icebergs.mode, 'exact');

  // 2. /api/init (no-cache, no ETag, gzip, echo fields, fp=1)
  const now = Date.now();
  const profileFrom = now - 600000;
  const bigFrom = now - 10 * DAY; // must clamp to to - 3*DAY
  const heatFrom = now - 5000;
  const initRes = await httpReq(port, `/api/init?symbol=NQ&tf=300&limit=5&to=${now}&profileFrom=${profileFrom}&va=0.7&bigFrom=${bigFrom}&min=10&heatRes=1000&heatFrom=${heatFrom}&heatLo=1&heatHi=1`, {
    headers: { 'Accept-Encoding': 'gzip' },
  });
  assert.equal(initRes.status, 200);
  assert.equal(initRes.headers['cache-control'], 'no-cache');
  assert.equal(initRes.headers.etag, undefined);
  assert.equal(initRes.headers['content-encoding'], 'gzip');
  const initBody = parseJsonBody(initRes);
  assert.equal(initBody.symbol, 'NQZ6');
  assert.equal(initBody.tick, 0.25);
  assert.equal(initBody.tf, 300);
  assert.equal(typeof initBody.serverTime, 'number');
  assert.deepEqual(initBody.symbols.map(s => s.symbol), ['NQZ6', 'GCZ6']);
  assert.ok(initBody.bars.bars.length <= 5);
  for (const bar of initBody.bars.bars) assert.ok(Array.isArray(bar.fp));
  assert.equal(initBody.profile.from, profileFrom);
  assert.equal(initBody.profile.to, now);
  assert.equal(initBody.bigtrades.from, now - 3 * DAY);
  assert.equal(initBody.bigtrades.to, now);
  assert.equal(initBody.bigtrades.min, 10);
  assert.equal(initBody.heatmap.from, heatFrom);
  assert.equal(initBody.heatmap.to, now);
  assert.equal(initBody.heatmap.res, 1000);
  for (const col of initBody.heatmap.cols) {
    assert.deepEqual(col.b, []);
    assert.deepEqual(col.a, []);
  }
  assert.equal((await httpReq(port, '/api/init?symbol=NOPE')).status, 404);

  // 3. /api/watchlist
  const wlRes = await httpReq(port, '/api/watchlist');
  assert.equal(wlRes.status, 200);
  assert.equal(wlRes.headers['cache-control'], 'no-store');
  const wl = parseJsonBody(wlRes);
  assert.ok(Array.isArray(wl) && wl.length > 0);
  assert.ok(wl.every(r => r.kind === 'EQ' && /^EQ:[^\s:]+$/.test(r.id)));

  // 4. /api/agents/*
  for (const path of ['/api/agents/providers', '/api/agents/jobs', '/api/agents/extensions']) {
    const r = await httpReq(port, path);
    assert.equal(r.status, 503);
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.equal(parseJsonBody(r).offline, true);
  }
  assert.equal((await httpReq(port, '/api/agents/jobs', { method: 'POST' })).status, 503);
  assert.equal((await httpReq(port, '/api/agents/jobs/abc/cancel', { method: 'POST' })).status, 503);
  assert.equal((await httpReq(port, '/api/agents/extensions/e1/rollback', { method: 'POST' })).status, 503);
  assert.equal((await httpReq(port, '/api/agents/providers', { method: 'POST' })).status, 405);
  assert.equal((await httpReq(port, '/api/agents/missing')).status, 404);

  // 5. /api/mbo/* (all must set Cache-Control: no-store)
  const mboPaths = [
    ['/api/mbo/capabilities?symbol=NQ', b => b.mode === 'exact' && b.symbol === 'NQZ6'],
    ['/api/mbo/capabilities?symbol=GC', b => b.mode === 'exact' && b.symbol === 'GCZ6'],
    ['/api/mbo/capabilities?symbol=NIFTY', b => b.mode === 'estimate' && b.tools.orders.mode === 'unavailable'],
    ['/api/mbo/capabilities?symbol=EQ:SBIN', b => b.mode === 'estimate' && b.tools.orders.mode === 'unavailable'],
    ['/api/mbo/capabilities?symbol=NIFTY_SPOT', b => b.mode === 'unavailable'],
    [`/api/mbo/events?symbol=NQ&from=${now - 3600000}&to=${now}`, b => b.mode === 'exact' && b.events.length > 0 && b.events.every(e => !('estimate' in e))],
    [`/api/mbo/events?symbol=NIFTY&from=${now - 3600000}&to=${now}`, b => b.mode === 'estimate' && b.events.length > 0 && b.events.every(e => e.estimate === true)],
    [`/api/mbo/events?symbol=NIFTY_SPOT&from=${now - 3600000}&to=${now}`, b => b.mode === 'unavailable' && b.events.length === 0 && !!b.reason],
    ['/api/mbo/flow?symbol=NQ', b => b.mode === 'exact' && b.b.length === 20 && b.a.length === 20],
    ['/api/mbo/flow?symbol=NIFTY_SPOT', b => b.mode === 'unavailable' && b.b.length === 0 && b.a.length === 0],
    [`/api/mbo/flow/history?symbol=NQ&from=${now - 60000}&to=${now}&res=10000`, b => b.mode === 'exact' && b.res === 10000 && b.cols.length > 0],
    [`/api/mbo/flow/history?symbol=NIFTY_SPOT&from=${now - 60000}&to=${now}`, b => b.mode === 'unavailable' && b.cols.length === 0],
    ['/api/mbo/settings?symbol=NQ', b => b.mode === 'exact' && b.orderMinSize === 50],
    ['/api/mbo/settings?symbol=NIFTY_SPOT', b => b.mode === 'unavailable' && !!b.reason],
    ['/api/mbo/status', b => b.ok === true && b.ready === true && typeof b.seqGaps === 'number' && typeof b.memoryMB === 'number' && !!b.symbols.NQ && !!b.symbols.GC],
  ];
  for (const [path, check] of mboPaths) {
    const r = await httpReq(port, path);
    assert.equal(r.status, 200, path);
    assert.equal(r.headers['cache-control'], 'no-store', path);
    const body = parseJsonBody(r);
    assert.ok(check(body), `failed check for ${path}: ${JSON.stringify(body).slice(0, 200)}`);
  }
  assert.equal((await httpReq(port, '/api/mbo/unknown')).status, 404);

  // 6. WebSocket: non-mbo client vs mbo clients (exact, estimate, unavailable)
  const wsPlain = await connectWs(port);
  const wsDefault = await connectWs(port);
  const wsMbo = await connectWs(port);
  const wsEst = await connectWs(port);
  const wsSpot = await connectWs(port);
  t.after(async () => {
    await Promise.all([wsPlain.close(), wsDefault.close(), wsMbo.close(), wsEst.close(), wsSpot.close()]);
  });

  wsPlain.send({ op: 'subscribe', symbol: 'NQ', channels: ['trades', 'book', 'heat'], depth: 5 });
  wsDefault.send({ op: 'subscribe', symbol: 'GC' });
  wsMbo.send({ op: 'subscribe', symbol: 'NQ', channels: ['mbo'] });
  wsEst.send({ op: 'subscribe', symbol: 'NIFTY', channels: ['mbo'] });
  wsSpot.send({ op: 'subscribe', symbol: 'NIFTY_SPOT', channels: ['mbo'] });

  await sleep(1250);

  // Plain client: exact same frame shapes as before, zero mbo frames
  const plainHello = wsPlain.frames.find(f => f.ch === 'hello');
  assert.ok(plainHello);
  assert.deepEqual(Object.keys(plainHello).sort(), ['ch', 'serverTime', 'symbols']);
  assert.deepEqual(plainHello.symbols.map(s => s.symbol), ['NQZ6', 'GCZ6']);
  for (const s of plainHello.symbols) assert.ok(!('mbo' in s));
  assert.ok(!wsPlain.frames.some(f => f.ch === 'mbo'));
  const plainBook = wsPlain.frames.find(f => f.ch === 'book');
  assert.ok(plainBook);
  assert.deepEqual(Object.keys(plainBook).sort(), ['asks', 'bids', 'ch', 'symbol', 'ts']);
  const plainHeat = wsPlain.frames.find(f => f.ch === 'heat');
  assert.ok(plainHeat);
  assert.deepEqual(Object.keys(plainHeat).sort(), ['a', 'b', 'ch', 'symbol', 't']);

  // Default channels client: never receives mbo
  assert.ok(!wsDefault.frames.some(f => f.ch === 'mbo'));

  // Exact mbo client: full initial frame, live event frames (<= 10 fps), flow frame, no trades/book/heat
  const mboFrames = wsMbo.frames.filter(f => f.ch === 'mbo');
  assert.ok(!wsMbo.frames.some(f => ['trades', 'book', 'heat'].includes(f.ch)));
  assert.equal(mboFrames[0].full, true);
  assert.equal(mboFrames[0].symbol, 'NQZ6');
  assert.equal(mboFrames[0].mode, 'exact');
  assert.equal(mboFrames[0].ready, true);
  assert.ok(mboFrames[0].lastReset && mboFrames[0].flow && mboFrames[0].tools);
  const mboEvFrames = mboFrames.filter(f => Array.isArray(f.events));
  assert.ok(mboEvFrames.length >= 2, `expected >=2 event frames, got ${mboEvFrames.length}`);
  assert.ok(mboEvFrames.length <= 13, `event frame rate exceeded 10 fps: ${mboEvFrames.length} in 1.25s`);
  assert.ok(mboFrames.some(f => !f.full && f.flow), 'expected periodic flow frame');

  // Verify same-id iceberg update appeared over WS
  const iceIds = mboEvFrames.flatMap(f => f.events).filter(e => e.k === 'iceberg').map(e => e.id);
  assert.ok(new Set(iceIds).size < iceIds.length, 'expected repeated iceberg id update');

  // Estimate mbo client
  const estFrames = wsEst.frames.filter(f => f.ch === 'mbo');
  assert.equal(estFrames[0].full, true);
  assert.equal(estFrames[0].symbol, 'NIFTYV6');
  assert.equal(estFrames[0].mode, 'estimate');
  const estEvs = estFrames.filter(f => Array.isArray(f.events)).flatMap(f => f.events);
  assert.ok(estEvs.length > 0);
  assert.ok(estEvs.every(e => e.estimate === true && e.k !== 'order'));

  // Unavailable mbo client: ONLY mode + tools (+ ch/symbol) and NOTHING after
  const spotFrames = wsSpot.frames.filter(f => f.ch === 'mbo');
  assert.equal(spotFrames.length, 1);
  assert.deepEqual(Object.keys(spotFrames[0]).sort(), ['ch', 'mode', 'symbol', 'tools']);
  assert.equal(spotFrames[0].mode, 'unavailable');

  // Unsubscribe stops mbo frames
  wsMbo.send({ op: 'unsubscribe', symbol: 'NQ' });
  const countBefore = wsMbo.frames.filter(f => f.ch === 'mbo').length;
  await sleep(400);
  assert.equal(wsMbo.frames.filter(f => f.ch === 'mbo').length, countBefore);
});
