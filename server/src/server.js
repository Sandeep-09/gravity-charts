import { createPanelRoutes } from './panel-routes.js';
import { DhanOptions } from './dhan-options.js';
import { MarketGateway } from './market-gateway.js';
import { createAgentProxy } from './agent-proxy.js';
import { volIndex, cot, fred, openInterest } from './extdata/index.js';
// Gravity Chart server: HTTP API (/api/*), WebSocket (/ws) and the static web app (/), on 127.0.0.1 only.
// Live ingest runs in a worker thread; backfill runs in a separate niced child process.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { Worker } from 'node:worker_threads';
import { spawn } from 'node:child_process';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { CONFIG, META, TFS, rootOf, isContract, tickOf, niftyInstrument } from './config.js';
import { stockInstruments, meta, isDhan, universeInfo } from './registry.js';
import { cmeSession, holidaysPayload } from './holidays.js';
import { openDb } from './db.js';
import { FlowScanner } from './flow-scanner.js';
import { HistoryReader } from './history.js';
import { sessionStart } from './time.js';
import { liveToRaw } from './heat.js';
import { activeContracts, exchangeOf } from './probe.js';
import { MboHub } from './mbo/hub.js';
import { mboCapabilities, mboMode } from './mbo/capabilities.js';
import { KINDS as MBO_KINDS, ASKED_KINDS, DEFAULT_KINDS } from './mbo/kinds.js';
import { mboSettings } from './mbo/settings.js';
import { parseMboOptions, viewOf, MAX_VIEWS } from './mbo/views.js';
import './mbo/queue.js';
import './mbo/depth.js';
import './mbo/alerts.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const STARTED = Date.now();
const markets = new MarketGateway({ upstream: process.env.GC_DHAN_UPSTREAM || '' });
const log = (...a) => console.log(new Date().toISOString(), ...a);

process.on('uncaughtException', (e) => log('[main] uncaught', e && e.stack ? e.stack : e));
process.on('unhandledRejection', (e) => log('[main] unhandled', e && e.stack ? e.stack : e));

// ---------------- storage ----------------
openDb().close(); // create schema before any reader/worker starts
const history = new HistoryReader({ onError: log });
const flowScanner = new FlowScanner({
  describe(symbol) {
    const root = rootOf(symbol);
    return { root, tick: tickOf(symbol), estimated: isDhan(symbol), bigMin: root === 'GC' ? 30 : 50 };
  },
  async previous(sym, from, to) {
    if (history.queue.length || history.active) throw new Error('History busy');
    const body = await history.run('bars', {sym, tf:60, from, to, limit:60, fp:false});
    return JSON.parse(body).bars;
  }
});

// ---------------- live state ----------------
let contracts = activeContracts();
const latestBook = new Map();   // sym -> {ts, bids, asks}
const tradeBuf = new Map();     // sym -> [[ts,price,size,side,agg,oid]]
let ingestStatus = { symbols: {}, contracts, errors: [] };
let backfillStatus = null;
let backfillPid = null;

// ---------------- order-by-order engine (its own thread; opt-in for clients) ----------------
const mbo = new MboHub({
  enabled: CONFIG.mboEnabled, heapMb: CONFIG.mboHeapMb, log,
  onEvents: broadcastMboEvents,
  onFlow: (sym, flow) => broadcastMbo(sym, { flow }),
  onView: (m) => broadcastMbo(m.sym, { view: m.view, args: m.args, data: m.data }, (s) => s.asked.views.some((v) => v.key === m.key)),
  onRestart: () => { for (const c of clients) for (const [sym, s] of c.subs) if (s.chans.has('mbo')) sendMboState(c, sym); },
});
let mboOverrides = {};
try { mboOverrides = JSON.parse(CONFIG.mboSettings || '{}'); } catch { /* the engine reports it */ }
const mboCapsOf = (m, sym) => mboCapabilities(m, CONFIG.mboEnabled, mboSettings(rootOf(sym), mboOverrides));
const mboCaps = (sym) => mboCapsOf(meta(sym), sym);

// ---------------- ingest worker ----------------
let worker = null;
let reqId = 0;
const pending = new Map();

function startWorker() {
  worker = new Worker(path.join(here, 'ingest-worker.js'));
  worker.on('message', onWorkerMessage);
  worker.on('error', (e) => log('[main] ingest worker error', e && e.stack ? e.stack : e));
  worker.on('exit', (code) => {
    log(`[main] ingest worker exited (${code}); restarting in 2 s`);
    worker = null;
    for (const [, p] of pending) { if (p.reject) p.reject(new Error('ingest writer restarted')); else p.resolve(null); }
    pending.clear();
    if (!shuttingDown) setTimeout(startWorker, 2000);
  });
  updateWorkerDepth();
}

function onWorkerMessage(m) {
  try {
    switch (m.type) {
      case 'trades': {
        let b = tradeBuf.get(m.sym);
        if (!b) tradeBuf.set(m.sym, (b = []));
        for (const r of m.rows) b.push(r);
        if (b.length > 200000) b.splice(0, b.length - 100000);
        flowScanner.feed(m.sym, m.rows);
        if (isDhan(m.sym)) mbo.feed('trades', m.sym, { rows: m.rows });
        break;
      }
      case 'price':
        for (const c of clients) if (c.subs.has(m.sym)) sendRaw(c, JSON.stringify({ ...m, ch: 'price', symbol: m.sym }));
        break;
      case 'book':
        latestBook.set(m.sym, { ts: m.ts, bids: m.bids, asks: m.asks, depthLevels: m.depthLevels });
        broadcastBook(m.sym);
        if (isDhan(m.sym)) mbo.feed('book', m.sym, { book: latestBook.get(m.sym) });
        break;
      case 'heat': {
        history.heat(m.sym, liveToRaw(m.col));
        broadcastHeat(m.sym, m.col);
        break;
      }
      case 'status':
        ingestStatus = m.data;
        if (m.data.contracts) contracts = m.data.contracts;
        break;
      case 'writeRes': {
        const p = pending.get(m.id);
        if (p) { pending.delete(m.id); if (m.error) p.reject(new Error(m.error)); else p.resolve(m.data); }
        break;
      }
      case 'bookRes': {
        const p = pending.get(m.id);
        if (p) { pending.delete(m.id); p.resolve(m.data); }
        break;
      }
    }
  } catch (e) {
    log('[main] worker message', e);
  }
}

function requestBook(sym, depth, orders) {
  return new Promise((resolve) => {
    if (!worker) return resolve(null);
    const id = ++reqId;
    const t = setTimeout(() => { pending.delete(id); resolve(null); }, 3000);
    pending.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); } });
    worker.postMessage({ type: 'bookReq', id, sym, depth, orders });
  });
}

function requestWrite(op, args) {
  return new Promise((resolve, reject) => {
    if (!worker) return reject(new Error('ingest writer unavailable'));
    const id = ++reqId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('ingest write timed out')); }, 25000);
    pending.set(id, { resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); } });
    worker.postMessage({ type: 'writeReq', id, op, args });
  });
}

// ---------------- backfill process ----------------
let backfill = null;
let shuttingDown = false;
function startBackfill() {
  if (!CONFIG.backfillEnabled) return;
  const script = path.join(here, 'backfill.js');
  let cmd = process.execPath, args = [script];
  if (fs.existsSync('/usr/bin/nice')) {
    args = ['-n', '19', ...(fs.existsSync('/usr/bin/ionice') ? ['/usr/bin/ionice', '-c3'] : []), process.execPath, script];
    cmd = '/usr/bin/nice';
  }
  backfill = spawn(cmd, args, { stdio: ['ignore', 'inherit', 'inherit', 'ipc'], env: process.env });
  backfillPid = backfill.pid;
  const child = backfill;
  child.on('message', (m) => {
    if (m?.type === 'backfill') backfillStatus = m.data;
    if (m?.type === 'storeRequest') {
      const reply = result => { if (child.connected) child.send({ type: 'storeResult', id: m.id, ...result }, () => {}); };
      requestWrite(m.op, m.args).then(data => reply({ data }), e => reply({ error: e.message }));
    }
  });
  backfill.on('exit', (code, sig) => {
    log(`[main] backfill exited (${code ?? sig}); restarting in 60 s`);
    backfill = null;
    if (!shuttingDown) setTimeout(startBackfill, 60000);
  });
  backfill.on('error', (e) => log('[main] backfill spawn error', e));
}

// ---------------- symbols / status ----------------
function resolveSymbol(s) {
  if (!s) return null;
  s = String(s).toUpperCase();
  if (isContract(s)) return s;
  if (META[s] && contracts[s]) return contracts[s];
  return null;
}

let symCache = { at: 0, v: null };
const summaryCache = { at: 0, session: null, values: {}, pending: null };
function refreshSummaries() {
  if (summaryCache.pending) return summaryCache.pending;
  const now = Date.now(), sOpen = sessionStart(now);
  if (now - summaryCache.at < 1000 && summaryCache.session === sOpen) return Promise.resolve(summaryCache.values);
  summaryCache.pending = history.run('summaries', { symbols: Object.values(contracts), sessionOpen: sOpen, now }, { priority: true })
    .then((values) => {
      summaryCache.at = Date.now(); summaryCache.session = sOpen; summaryCache.values = values;
      symCache.at = 0; statusCache.at = 0;
      return values;
    })
    .catch((e) => { log('[main] summaries', e.message); return summaryCache.values; })
    .finally(() => { summaryCache.pending = null; });
  return summaryCache.pending;
}
function symbols() { return markets.symbols(localSymbols()); }
function localSymbols() {
  if (Date.now() - symCache.at < 1000 && symCache.v) return symCache.v;
  const now = Date.now();
  const sOpen = sessionStart(now);
  const out = [];
  for (const [root, sym] of Object.entries(contracts)) {
    const m = META[root];
    if (!m) continue;
    const { last = null, prev = null, day = { volume: 0 } } = summaryCache.values[sym] || {};
    const st = ingestStatus.symbols[sym];
    out.push({
      symbol: sym, root, name: m.name, exchange: exchangeOf(root), tick: m.tick, pointValue: m.pointValue, decimals: m.decimals,
      live: !!(st && st.lastEventAgeMs != null && st.lastEventAgeMs < 60000),
      lastPrice: st?.lastPrice ?? (last ? last.price : null), lastTs: (root === 'NIFTY_SPOT' ? st?.lastPriceMs : st?.lastTradeMs) ?? (last ? last.ts : null), prevClose: st?.prevClose ?? prev, dayVolume: st?.dayVolume ?? day.volume,
      session: { tz: m.tz || 'America/New_York', open: m.open || '18:00', close: m.close || '17:00', rthOpen: m.rthOpen, rthClose: m.rthClose },
      ...(root === 'NIFTY_SPOT' ? { ...m, dayVolume:null, lastQuoteAgeMs:st?.lastQuoteAgeMs ?? st?.lastEventAgeMs ?? null } : {}),
      ...(root === 'NIFTY' ? { provider: 'Dhan', bookType: 'MBP', depthLevels: 200, orderFlow: 'estimated', quantityUnit: 'lots', currency: 'INR',
        tz: m.tz, kind: 'FUTIDX', underlying: 'NIFTY', classification: CONFIG.dhanClassification, lotSize: m.lotSize, securityId: niftyInstrument()?.securityId, expiry: niftyInstrument()?.expiry, tradingSymbol: niftyInstrument()?.tradingSymbol,
        oi: st?.oi ?? null, recordingStartedAt: st?.recordingStartedAt ?? null } : {}),
    });
  }
  for (const m of stockInstruments()) {
    const st = ingestStatus.symbols[m.id] || {};
    out.push({ ...m, live: st.lastEventAgeMs != null && st.lastEventAgeMs < 60000,
      lastPrice: st.lastPrice ?? null, lastTs: st.lastTradeMs ?? null,
      prevClose: st.prevClose ?? null, dayVolume: st.dayVolume ?? 0,
      depthLevels: st.depthLevels || 5, oi: st.oi ?? null,
      recordingStartedAt: st.recordingStartedAt ?? null });
  }
  symCache = { at: now, v: out };
  return out;
}

// CPU accounting for the whole process (main + ingest worker threads).
let cpuPrev = process.cpuUsage(), cpuPrevAt = Date.now(), cpuPct = 0;
let bfCpuPrev = null, bfCpuPct = null;
setInterval(() => {
  const c = process.cpuUsage(cpuPrev), now = Date.now();
  cpuPct = ((c.user + c.system) / 1000) / (now - cpuPrevAt) * 100;
  cpuPrev = process.cpuUsage(); cpuPrevAt = now;
  if (backfillPid) {
    try {
      const f = fs.readFileSync(`/proc/${backfillPid}/stat`, 'utf8').split(') ')[1].split(' ');
      const ticks = +f[11] + +f[12];
      if (bfCpuPrev) bfCpuPct = ((ticks - bfCpuPrev.ticks) / 100) / ((now - bfCpuPrev.at) / 1000) * 100;
      bfCpuPrev = { ticks, at: now };
    } catch { bfCpuPct = null; }
  }
}, 5000).unref();
const eld = monitorEventLoopDelay({ resolution: 20 });
eld.enable();

let statusCache = { at: 0, v: null };
function statusPayload() { return markets.mergedStatus(localStatusPayload()); }
function localStatusPayload() {
  if (Date.now() - statusCache.at < 1000 && statusCache.v) return statusCache.v;
  const now = Date.now();
  const sOpen = sessionStart(now);
  const syms = [];
  for (const [root, sym] of Object.entries(contracts)) {
    if (!META[root]) continue;
    const st = ingestStatus.symbols[sym] || {};
    const tradesToday = summaryCache.values[sym]?.day.trades ?? null;
    syms.push({
      symbol: sym, root,
      ...(root === 'NIFTY_SPOT' ? { provider:'Dhan', kind:'INDEX', depthLevels:0, volumeAvailable:false, orderFlow:'unavailable', lastQuoteAgeMs:st.lastQuoteAgeMs, timestampOffsetMs:st.timestampOffsetMs, historyBars:st.historyBars, historyError:st.historyError, feedErrors:st.errors || [] } : {}),
      ...(root === 'NIFTY' ? { provider: 'Dhan', classification: st.classification, depthLevels: st.depthLevels, connections: st.connections, lastDepthAgeMs: st.lastDepthAgeMs, orderFlow: 'estimated',
        quantityUnit: 'lots', oi: st.oi, dayVolume: st.dayVolume, recordingStartedAt: st.recordingStartedAt, recordedEvents: st.recordedEvents,
        historyBars: st.historyBars, historyError: st.historyError, feedErrors: st.errors || [], malformed: st.malformed } : {}),
      instance: st.instance ?? null, session: st.session ?? null, folder: st.folder ?? null, segment: st.segment ?? null,
      lastEventAgeMs: st.lastEventAgeMs ?? null, tradesToday, bookLevels: st.bookLevels ?? 0, bookKnown: !!st.bookKnown,
      probeDroppedCallbacks: st.probe ? st.probe.dropped : null,
      probeSnapshotAgeMs: st.probe && st.probe.writtenAt ? now - st.probe.writtenAt : null,
      readBehindBytes: st.readBehindBytes ?? null,
      crossCheck: st.crossCheck ?? null,
      checkpointCheck: st.checkpointCheck ?? null,
      counts: st.counts ?? null,
      followers: st.followers ?? [],
      backfill: backfillStatus ? { phase: backfillStatus.phase, heat: backfillStatus.heat, tradesDb: backfillStatus.tradesDb, extracted: backfillStatus.extracted, zst: backfillStatus.zst } : null,
      errors: ingestStatus.errors || [],
    });
  }
  const mem = process.memoryUsage();
  const v = {
    serverTime: now, uptimeS: Math.round((now - STARTED) / 1000), sessionOpen: sOpen,
    symbols: syms,
    storage: ingestStatus.storage || null,
    dhan: ingestStatus.dhan || null,
    process: {
      pid: process.pid, cpuPct: Math.round(cpuPct * 10) / 10, rssMB: Math.round(mem.rss / 1048576), heapMB: Math.round(mem.heapUsed / 1048576),
      eventLoopP99Ms: Math.round(eld.percentile(99) / 1e6), backfillPid, backfillCpuPct: bfCpuPct == null ? null : Math.round(bfCpuPct * 10) / 10,
      historyReady: history.ready, historyQueued: history.queue.length, historyBusy: !!history.active,
    },
    ws: { clients: clients.size },
    fnoList: universeInfo(),
    cmeMarket: { equity: cmeSession(now), metals: cmeSession(now, 'metals') },
    backfill: backfillStatus,
  };
  eld.reset();
  statusCache = { at: now, v };
  return v;
}

// ---------------- HTTP helpers ----------------
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

function sendJson(req, res, code, obj, extra = null) {
  const body = Buffer.isBuffer(obj) ? obj : Buffer.from(JSON.stringify(obj));
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Accept-Encoding', ...extra };
  if (code === 200 && headers.ETag && ifNoneMatch(req, headers.ETag)) {
    res.writeHead(304, { ETag: headers.ETag, 'Cache-Control': headers['Cache-Control'], Vary: 'Accept-Encoding' });
    return res.end();
  }
  if (body.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    zlib.gzip(body, { level: body.length > (1 << 20) ? 1 : 5 }, (err, gz) => {
      if (err) { res.writeHead(code, { ...headers, 'Content-Length': body.length }); return res.end(body); }
      res.writeHead(code, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': gz.length });
      res.end(gz);
    });
    return;
  }
  res.writeHead(code, { ...headers, 'Content-Length': body.length });
  res.end(body);
}

function intParam(q, k, def, min = -Infinity, max = Infinity) {
  const v = q.get(k);
  if (v === null || v === '') return def;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new HttpError(400, `bad ${k}`);
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function symParam(q) {
  const raw = q.get('symbol');
  if (!raw) throw new HttpError(400, 'symbol required');
  const sym = resolveSymbol(raw);
  if (!sym) throw new HttpError(404, `unknown symbol ${raw}`);
  return sym;
}

function ifNoneMatch(req, etag) {
  const h = req.headers['if-none-match'];
  if (!h) return false;
  return h.split(',').some((x) => { x = x.trim(); return x === etag || x === `W/${etag}` || x === '*'; });
}

// History caching: every history body carries a strong ETag (content hash). A range whose explicit `to`
// is older than HISTORY_CLOSED_MS is closed: browsers may reuse it for GC_HISTORY_MAX_AGE seconds
// (backfill can still fill old gaps, hence a bounded max-age rather than `immutable`). Everything else
// must be revalidated (no-cache + ETag -> 304 when unchanged).
const HISTORY_CLOSED_MS = 5 * 60e3;
const HISTORY_MAX_AGE = Number(process.env.GC_HISTORY_MAX_AGE ?? 300);
function cacheHeaders(q, to, etag) {
  const closed = q.get('to') !== null && to < Date.now() - HISTORY_CLOSED_MS;
  const h = { 'Cache-Control': closed ? `private, max-age=${HISTORY_MAX_AGE}` : 'no-cache' };
  if (etag) h.ETag = etag;
  return h;
}

async function historyResponse(req, res, op, args, q = null, prefix = null) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  res.once('close', cancel);
  try {
    let body = await history.run(op, args, { signal: controller.signal });
    // /api/init prepends live fields (serverTime, symbols), so the worker body's hash does not describe it.
    const headers = q ? cacheHeaders(q, args.to, prefix ? null : body.etag) : null;
    if (prefix) body = Buffer.concat([Buffer.from(prefix), body.subarray(1)]); // splice fields in front of the worker's '{'
    if (!res.destroyed) return sendJson(req, res, 200, body, headers);
  } finally { res.removeListener('close', cancel); }
}

const dhanOptions = new DhanOptions();

// ---------------- API ----------------
async function api(req, res, url) {
  const q = url.searchParams;
  const now = Date.now();
  const cancel = new AbortController();
  const abort = () => cancel.abort();
  res.once('close', abort);
  let routed;
  try { routed = await markets.api(url, localSymbols(), cancel.signal); } finally { res.removeListener('close', abort); }
  if (routed) return sendJson(req, res, routed.code, routed.body, routed.headers);
  switch (url.pathname) {
    case '/api/ext/volindex':
      return sendJson(req, res, 200, await volIndex(q.get('symbol') || 'NQ'));
    case '/api/ext/cot':
      return sendJson(req, res, 200, await cot(q.get('symbol') || 'NQ'));
    case '/api/ext/series':
      return sendJson(req, res, 200, await fred(q.get('id') || 'DGS10'));
    case '/api/ext/openinterest':
      return sendJson(req, res, 200, openInterest(q.get('symbol') || 'NQ'));
    case '/api/symbols':
      await refreshSummaries();
      if (q.get('caps') === '1') return sendJson(req, res, 200, symbols().map((s) => ({ ...s, mbo: mboCapsOf(s, s.symbol) })));
      return sendJson(req, res, 200, symbols());
    case '/api/options':
      return sendJson(req, res, 200, await dhanOptions.get(symParam(q)));
    case '/api/holidays':
      return sendJson(req, res, 200, holidaysPayload());
    case '/api/watchlist':
      return sendJson(req, res, 200, ingestStatus.watchlist || []);
    case '/api/flow-scanner':
      return sendJson(req, res, 200, flowScanner.snapshot(now), { 'Cache-Control': 'no-store' });
    case '/api/status':
      return sendJson(req, res, 200, statusPayload());
    case '/api/bars': {
      const sym = symParam(q);
      const tf = intParam(q, 'tf', 300);
      if (!TFS.includes(tf)) throw new HttpError(400, `tf must be one of ${TFS.join(',')}`);
      const to = intParam(q, 'to', now);
      const from = q.get('from') ? intParam(q, 'from', null) : null;
      const limit = intParam(q, 'limit', 500, 1, 5000);
      const fp = q.get('fp') === '1' || q.get('fp') === 'true';
      return historyResponse(req, res, 'bars', { sym, tf, from, to, limit, fp }, q);
    }
    case '/api/trades': {
      const sym = symParam(q);
      const to = intParam(q, 'to', now);
      const from = q.get('from') ? intParam(q, 'from', null) : null;
      const limit = intParam(q, 'limit', 5000, 1, 100000);
      return historyResponse(req, res, 'trades', { sym, from, to, limit }, q);
    }
    case '/api/bigtrades': {
      const sym = symParam(q);
      const to = intParam(q, 'to', now);
      let from = intParam(q, 'from', sessionStart(to, sym));
      if (to - from > 3 * 86400e3) from = to - 3 * 86400e3; // bound the scan
      const min = Number(q.get('min') ?? 1);
      if (!Number.isFinite(min)) throw new HttpError(400, 'bad min');
      return historyResponse(req, res, 'bigtrades', { sym, from, to, min }, q);
    }
    case '/api/profile': {
      const sym = symParam(q);
      const to = intParam(q, 'to', now);
      const from = intParam(q, 'from', sessionStart(to, sym));
      const va = Math.min(1, Math.max(0.01, Number(q.get('va') ?? 0.7) || 0.7));
      return historyResponse(req, res, 'profile', { sym, from, to, va }, q);
    }
    case '/api/lvn': {
      const sym = symParam(q);
      if (isDhan(sym)) throw new HttpError(400, 'LVN zones are for CME futures only');
      return historyResponse(req, res, 'lvn', { sym, at: intParam(q, 'at', now), now });
    }
    case '/api/heatmap': {
      const sym = symParam(q);
      const res0 = intParam(q, 'res', 1000, 1000, 86400e3);
      const resMs = Math.max(1000, Math.round(res0 / 1000) * 1000);
      const to = intParam(q, 'to', now);
      let from = intParam(q, 'from', to - 300 * resMs);
      if ((to - from) / resMs > 5000) from = to - 5000 * resMs;
      const lo = q.get('lo') ? intParam(q, 'lo', null) : -Infinity;
      const hi = q.get('hi') ? intParam(q, 'hi', null) : Infinity;
      return historyResponse(req, res, 'heatmap', { sym, from, to, resMs, lo, hi }, q);
    }
    case '/api/init': {
      // One round trip for a chart open: symbols + bars(fp=1) + session profile + big trades + heatmap slice.
      const sym = symParam(q);
      const tf = intParam(q, 'tf', 300);
      if (!TFS.includes(tf)) throw new HttpError(400, `tf must be one of ${TFS.join(',')}`);
      const to = intParam(q, 'to', now);
      const limit = intParam(q, 'limit', 500, 1, 5000);
      const sOpen = sessionStart(to, sym);
      const profile = { from: intParam(q, 'profileFrom', sOpen), to, va: Math.min(1, Math.max(0.01, Number(q.get('va') ?? 0.7) || 0.7)) };
      const big = { from: intParam(q, 'bigFrom', sOpen), to, min: Number(q.get('min') ?? 1) };
      if (!Number.isFinite(big.min)) throw new HttpError(400, 'bad min');
      if (to - big.from > 3 * 86400e3) big.from = to - 3 * 86400e3;
      const resMs = Math.max(1000, Math.round(intParam(q, 'heatRes', 1000, 1000, 86400e3) / 1000) * 1000);
      const heat = { from: intParam(q, 'heatFrom', to - 300 * resMs), to, resMs,
        lo: q.get('heatLo') ? intParam(q, 'heatLo', null) : -Infinity, hi: q.get('heatHi') ? intParam(q, 'heatHi', null) : Infinity };
      if ((to - heat.from) / resMs > 5000) heat.from = to - 5000 * resMs;
      await refreshSummaries();
      const prefix = `{"serverTime":${Date.now()},"symbols":${JSON.stringify(symbols())},`;
      return historyResponse(req, res, 'init', { sym, tf, to, limit, profile, big, heat }, q, prefix);
    }
    case '/api/book': {
      const sym = symParam(q);
      const depth = intParam(q, 'depth', 50, 1, 5000);
      const orders = q.get('orders') === '1' || q.get('orders') === 'true';
      const b = await requestBook(sym, depth, orders);
      if (!b) throw new HttpError(503, 'book not available yet');
      return sendJson(req, res, 200, { symbol: sym, ts: b.ts, bids: b.bids, asks: b.asks, depthLevels: b.depthLevels });
    }
    case '/api/mbo/capabilities': {
      const sym = symParam(q), tools = mboCaps(sym);
      return sendJson(req, res, 200, { symbol: sym, mode: mboMode(tools), tools });
    }
    case '/api/mbo/status':
      return sendJson(req, res, 200, { enabled: CONFIG.mboEnabled, running: !!mbo.worker, restarts: mbo.restarts, skippedCopies: mbo.skippedTotal,
        ...(mbo.worker ? await mbo.query('status') : {}) });
    case '/api/mbo/settings':
    case '/api/mbo/events':
    case '/api/mbo/flow':
    case '/api/mbo/flow/history': {
      const sym = symParam(q), caps = mboCaps(sym), mode = mboMode(caps), tick = tickOf(sym), head = { symbol: sym, tick, mode };
      const op = url.pathname.slice('/api/mbo/'.length);
      if (mode === 'unavailable') return sendJson(req, res, 200, { ...head, reason: caps.flow.reason, ...(op === 'events' ? { events: [], truncated: false } : op === 'flow/history' ? { cols: [] } : {}) });
      if (op === 'settings') return sendJson(req, res, 200, { ...head, settings: await mbo.query('settings', { sym }) });
      if (op === 'flow') return sendJson(req, res, 200, { ...head, ...await mbo.query('flow', { sym }) });
      const to = intParam(q, 'to', now), from = intParam(q, 'from', sessionStart(to, sym));
      if (op === 'events') {
        const kinds = q.get('kinds') ? q.get('kinds').split(',') : DEFAULT_KINDS;
        if (kinds.some((k) => !MBO_KINDS.includes(k))) throw new HttpError(400, `kinds must be from ${MBO_KINDS.join(',')}`);
        const num = (k) => { const v = Number(q.get(k) ?? 0); if (!Number.isFinite(v)) throw new HttpError(400, `bad ${k}`); return v; };
        const r = await mbo.query('events', { sym, from, to, kinds, limit: intParam(q, 'limit', 2000, 1, 20000), minConf: num('minConf'), minSize: num('minSize') });
        return sendJson(req, res, 200, { ...head, from, to, ...r });
      }
      const resMs = Math.max(10000, Math.round(intParam(q, 'res', 10000, 10000, 86400e3) / 10000) * 10000);
      const r = await mbo.query('flowHistory', { sym, from, to, resMs, lo: q.get('lo') ? intParam(q, 'lo', null) : -Infinity, hi: q.get('hi') ? intParam(q, 'hi', null) : Infinity });
      return sendJson(req, res, 200, { ...head, from, to, res: resMs, ...r });
    }
    case '/api/mbo/queue':
    case '/api/mbo/depth':
    case '/api/mbo/alerts':
    case '/api/mbo/depth/history':
    case '/api/mbo/liquidity':
    case '/api/mbo/liquidity/history': {
      const sym = symParam(q), [type, past] = url.pathname.slice('/api/mbo/'.length).split('/'), { mode, reason } = mboCaps(sym)[type], head = { symbol: sym, tick: tickOf(sym), mode, reason };
      if (mode === 'unavailable') return sendJson(req, res, 200, head);
      const raw = Object.fromEntries(q);
      if (type === 'queue' && raw.place) { const [side, pt, t] = raw.place.split(','); raw.place = { side, pt, t }; }
      let view;
      try { view = viewOf(type, raw, isDhan(sym)); } catch (e) { throw new HttpError(400, e.message); }
      if (past) {
        const to = intParam(q, 'to', now), from = intParam(q, 'from', to - 3600e3), resMs = Math.ceil(intParam(q, 'res', 1000, 1000, 86400e3) / 1000) * 1000;
        return sendJson(req, res, 200, { ...head, from, to, ...(type === 'depth' ? { res: resMs } : {}), min: view.args.min, max: view.args.max,
          ...await mbo.query('viewHistory', { sym, type, args: view.args, from, to, resMs, lo: q.get('lo') ? intParam(q, 'lo', null) : -Infinity, hi: q.get('hi') ? intParam(q, 'hi', null) : Infinity }) });
      }
      return sendJson(req, res, 200, { ...head, ...await mbo.query('view', { sym, type, args: view.args }) });
    }
    case '/api/mbo/strong':
    case '/api/mbo/large': {
      const sym = symParam(q), tool = url.pathname.slice('/api/mbo/'.length), { mode, reason } = mboCaps(sym)[tool], head = { symbol: sym, tick: tickOf(sym), mode, reason };
      return sendJson(req, res, 200, mode === 'unavailable' ? head : { ...head, ...await mbo.query(tool, { sym }) });
    }
    default:
      throw new HttpError(404, 'not found');
  }
}

// ---------------- static web app ----------------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.woff': 'font/woff', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json',
};
const PLACEHOLDER = '<!doctype html><meta charset="utf-8"><title>Gravity Chart</title>' +
  '<body style="font:14px system-ui;background:#0b0e13;color:#c9d1d9;padding:40px">' +
  '<h1 style="font-size:18px">Gravity Chart</h1><p>The web app is not deployed yet. The API is up: ' +
  '<a style="color:#58a6ff" href="/api/status">/api/status</a></p></body>';

function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  const root = path.resolve(CONFIG.webDir);
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { res.writeHead(400); return res.end(); }
  if (rel.includes('\0')) { res.writeHead(400); return res.end(); }
  let file = path.resolve(root, '.' + rel);
  if (file !== root && !file.startsWith(root + path.sep)) { res.writeHead(403); return res.end(); }
  let st;
  try {
    st = fs.statSync(file);
    if (st.isDirectory()) { file = path.join(file, 'index.html'); st = fs.statSync(file); }
  } catch {
    st = null;
  }
  if (!st || !st.isFile()) {
    if (rel === '/' || rel === '/index.html') {
      res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(req.method === 'HEAD' ? undefined : PLACEHOLDER);
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end('not found');
  }
  let html = null;
  if (file === path.join(root, 'index.html')) {
    html = Buffer.from(fs.readFileSync(file, 'utf8').replace('<!-- GRAVITY_RUNTIME -->',
      `<script>document.documentElement.dataset.marketScope=${JSON.stringify(CONFIG.marketScope)};</script>`));
  }
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}-${html ? CONFIG.marketScope : 'static'}"`;
  const headers = {
    'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': 'no-cache', ETag: etag, 'Last-Modified': new Date(st.mtimeMs).toUTCString(),
    'X-Content-Type-Options': 'nosniff',
  };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
  headers['Content-Length'] = html ? html.length : st.size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  if (html) return res.end(html);
  const s = fs.createReadStream(file);
  s.on('error', () => res.destroy());
  s.pipe(res);
}

const panelRoutes = createPanelRoutes({ dataDir: CONFIG.dataDir, dhanOptions, tickOf, log });
const proxyAgents = createAgentProxy();
const server = http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { res.writeHead(400); return res.end(); }
  if (url.pathname.startsWith('/api/agents/')) {
    proxyAgents(req, res, url).catch(() => { if (!res.headersSent) sendJson(req, res, 503, { error: 'Agent service unavailable' }); else res.destroy(); });
    return;
  }
  if (panelRoutes(req, res, url)) return;
  if (url.pathname.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(req, res, 405, { error: 'method not allowed' });
    api(req, res, url).catch((e) => {
      if (res.destroyed) return;
      const code = e instanceof HttpError ? e.code : e.status || 500;
      if (code === 500) log('[main] api error', url.pathname + url.search, e && e.stack ? e.stack : e);
      if (!res.headersSent) sendJson(req, res, code, { error: String(e.message || e) });
      else res.destroy();
    });
    return;
  }
  serveStatic(req, res, url);
});
server.keepAliveTimeout = 65000;
server.requestTimeout = 30000;

// ---------------- WebSocket ----------------
const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false, clientTracking: false });
const clients = new Set();
const BOOK_SKIP_BYTES = 1 << 20, HEAT_SKIP_BYTES = 4 << 20, KILL_BYTES = 32 << 20;

server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => socket.destroy());
  let pathname = '';
  try { pathname = new URL(req.url, 'http://localhost').pathname; } catch { /* bad url */ }
  if (pathname !== '/ws') { socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'); socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws));
});

function sendRaw(c, str) {
  if (c.ws.readyState !== 1) return;
  if (c.ws.bufferedAmount > KILL_BYTES) { log('[ws] client too slow; closing'); c.ws.terminate(); return; }
  c.ws.send(str);
}

function onConnection(ws) {
  const c = { ws, subs: new Map(), alive: true, lastPong: Date.now() };
  clients.add(c);
  c.market = markets.attach(m => sendRaw(c, JSON.stringify(m)), localSymbols, localStatusPayload);
  ws.on('pong', () => { c.lastPong = Date.now(); });
  ws.on('error', () => {});
  ws.on('close', () => { c.market?.close(); clients.delete(c); updateWorkerDepth(); updateMboInterest(); });
  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    let m;
    try { m = JSON.parse(data.toString()); } catch { return sendRaw(c, JSON.stringify({ ch: 'error', error: 'bad json' })); }
    try { onClientMessage(c, m); } catch (e) { sendRaw(c, JSON.stringify({ ch: 'error', error: String(e.message || e) })); }
  });
  sendRaw(c, JSON.stringify({ ch: 'hello', serverTime: Date.now(), symbols: symbols() }));
}

function onClientMessage(c, m) {
  if (!m || typeof m !== 'object') return;
  if (c.market?.handle(m)) {
    if (m.op === 'focus') { c.focus = null; updateWorkerDepth(); }
    return;
  }
  if (m.op === 'subscribe' && Array.isArray(m.channels) && m.channels.includes('watch')) {
    c.watch = true;
    sendRaw(c, JSON.stringify({ ch: 'watch', full: true, rows: ingestStatus.watchlist || [], pins: ingestStatus.dhan?.pins || [] }));
    return;
  }
  if (m.op === 'focus') {
    const sym = m.symbol ? resolveSymbol(m.symbol) : null;
    if (m.symbol && !sym) throw new Error('unknown focus symbol');
    c.focus = sym; c.focusAt = Date.now(); updateWorkerDepth(); return;
  }
  if (m.op === 'pin') {
    if (!Array.isArray(m.symbols) || m.symbols.length > 1000) throw new Error('invalid pins');
    const pins = [...new Set(m.symbols.map(resolveSymbol))];
    if (pins.some(id => !id || !meta(id)?.kind || !id.includes(':'))) throw new Error('unknown stock pin');
    worker?.postMessage({ type: 'dhanInterest', pins, ...clientInterest() }); return;
  }
  if (m.op === 'subscribe') {
    const sym = resolveSymbol(m.symbol);
    if (!sym) return sendRaw(c, JSON.stringify({ ch: 'error', error: `unknown symbol ${m.symbol}` }));
    const chans = new Set(Array.isArray(m.channels) && m.channels.length ? m.channels.filter((x) => ['trades', 'book', 'heat', 'mbo'].includes(x)) : ['trades', 'book', 'heat']);
    const depth = Math.max(1, Math.min(1000, Number(m.depth) || 100));
    const asked = parseMboOptions(chans.has('mbo') ? m.mbo : null, isDhan(sym));
    if (asked.views.length) { const all = mboViews(); if (asked.views.some((v) => !all.has(`${sym} ${v.key}`)) && all.size + asked.views.length > MAX_VIEWS) throw new Error('too many live order-by-order views; try later'); }
    c.subs.set(sym, { chans, depth, asked });
    updateWorkerDepth();
    sendRaw(c, JSON.stringify({ ch: 'subscribed', symbol: sym, channels: [...chans], depth }));
    if (chans.has('book')) {
      const b = latestBook.get(sym);
      if (b) sendRaw(c, bookFrame(sym, b, depth));
    }
    updateMboInterest();
    if (chans.has('mbo')) sendMboState(c, sym);
  } else if (m.op === 'unsubscribe') {
    if (!m.symbol) c.watch = false;
    const sym = m.symbol ? resolveSymbol(m.symbol) : null;
    if (sym) c.subs.delete(sym); else c.subs.clear();
    updateWorkerDepth(); updateMboInterest();
    sendRaw(c, JSON.stringify({ ch: 'unsubscribed', symbol: sym }));
  } else if (m.op === 'ping') {
    sendRaw(c, JSON.stringify({ ch: 'pong', t: Date.now() }));
  }
}

function updateMboInterest() {
  const syms = new Set();
  for (const c of clients) for (const [sym, s] of c.subs) if (s.chans.has('mbo')) syms.add(sym);
  if (syms.size || mbo.syms.length) mbo.interest(syms);
  mbo.views([...mboViews().values()]);
}

function mboViews() {
  const all = new Map();
  for (const c of clients) for (const [sym, s] of c.subs) for (const v of s.asked.views) all.set(`${sym} ${v.key}`, { sym, ...v });
  return all;
}

/** First frame of the `mbo` channel: what the symbol can do and where the engine stands. */
async function sendMboState(c, sym) {
  const tools = mboCaps(sym), mode = mboMode(tools), frame = { ch: 'mbo', symbol: sym, full: true, mode, tools };
  if (mode === 'unavailable') return sendRaw(c, JSON.stringify(frame));
  let state;
  try { state = await mbo.query('state', { sym }); } catch (e) { state = { ready: false, error: e.message }; }
  if (c.subs.get(sym)?.chans.has('mbo')) sendRaw(c, JSON.stringify({ ...frame, ...state }));
}

/** Kinds added after v1.6 go only to the clients that named them. */
function broadcastMboEvents(sym, events) {
  const plain = events.filter((e) => !ASKED_KINDS.includes(e.k));
  if (plain.length === events.length) return broadcastMbo(sym, { events });
  const groups = new Map();
  for (const c of clients) { const s = c.subs.get(sym); if (s?.chans.has('mbo')) groups.set(s.asked.kinds.join(), s.asked.kinds); }
  for (const [key, kinds] of groups) {
    const some = kinds.length ? events.filter((e) => !ASKED_KINDS.includes(e.k) || kinds.includes(e.k)) : plain;
    if (some.length) broadcastMbo(sym, { events: some }, (s) => s.asked.kinds.join() === key);
  }
}

function broadcastMbo(sym, body, wants = () => true) {
  let f = null;
  for (const c of clients) {
    const s = c.subs.get(sym);
    if (!s?.chans.has('mbo') || !wants(s) || c.ws.bufferedAmount > BOOK_SKIP_BYTES) continue; // events can be read again over HTTP
    f ||= JSON.stringify({ ch: 'mbo', symbol: sym, ...body });
    sendRaw(c, f);
  }
}

function clientInterest() {
  const open = [...new Set([...clients].flatMap(c => [...c.subs.keys()]))].filter(id => id.includes(':'));
  const active = [...clients].filter(c => c.focus).sort((a,b) => (b.focusAt || 0)-(a.focusAt || 0))[0];
  return { open, focus: active?.focus || null };
}
function updateWorkerDepth() {
  let d = 200;
  for (const c of clients) for (const s of c.subs.values()) if (s.depth > d) d = s.depth;
  if (worker) {
    worker.postMessage({ type: 'depth', n: d });
    worker.postMessage({ type: 'dhanInterest', ...clientInterest() });
  }
}

function bookFrame(sym, b, depth) {
  return JSON.stringify({ ch: 'book', symbol: sym, ts: b.ts, depthLevels: b.depthLevels, bids: b.bids.slice(0, depth), asks: b.asks.slice(0, depth) });
}

const bookSentAt = new Map(), bookTimer = new Map();
function broadcastBook(sym) {
  // Cap of one frame per CONFIG.bookPostMs per symbol; a frame arriving early is sent (latest state) when the interval ends.
  const wait = CONFIG.bookPostMs - (Date.now() - (bookSentAt.get(sym) || 0));
  if (wait > 0) {
    if (!bookTimer.has(sym)) bookTimer.set(sym, setTimeout(() => { bookTimer.delete(sym); broadcastBook(sym); }, wait));
    return;
  }
  bookSentAt.set(sym, Date.now());
  const b = latestBook.get(sym);
  if (!b) return;
  const frames = new Map();
  for (const c of clients) {
    const s = c.subs.get(sym);
    if (!s || !s.chans.has('book')) continue;
    if (c.ws.bufferedAmount > BOOK_SKIP_BYTES) continue; // slow client: drop this frame, the next one is a full snapshot
    let f = frames.get(s.depth);
    if (!f) frames.set(s.depth, (f = bookFrame(sym, b, s.depth)));
    sendRaw(c, f);
  }
}

function broadcastHeat(sym, col) {
  let f = null;
  for (const c of clients) {
    const s = c.subs.get(sym);
    if (!s || !s.chans.has('heat')) continue;
    if (c.ws.bufferedAmount > HEAT_SKIP_BYTES) continue;
    if (!f) f = JSON.stringify({ ch: 'heat', symbol: sym, t: col.t, b: col.b, a: col.a });
    sendRaw(c, f);
  }
}

setInterval(() => {
  for (const [sym, rows] of tradeBuf) {
    if (!rows.length) continue;
    tradeBuf.set(sym, []);
    let f = null;
    for (const c of clients) {
      const s = c.subs.get(sym);
      if (!s || !s.chans.has('trades')) continue;
      if (!f) f = JSON.stringify({ ch: 'trades', symbol: sym, data: rows });
      sendRaw(c, f);
    }
  }
}, CONFIG.tradePushMs);

let previousWatch = new Map();
setInterval(() => {
  const rows = ingestStatus.watchlist || [], next = new Map(), changed = [];
  for (const row of rows) {
    const encoded = JSON.stringify(row); next.set(row.id, encoded);
    if (previousWatch.get(row.id) !== encoded) changed.push(row);
  }
  const removed = [...previousWatch.keys()].filter(id => !next.has(id)); previousWatch = next;
  const frame = JSON.stringify({ ch: 'watch', rows: changed, removed, pins: ingestStatus.dhan?.pins || [] });
  for (const c of clients) if (c.watch && c.ws.bufferedAmount < BOOK_SKIP_BYTES) sendRaw(c, frame);
}, 1000);

setInterval(() => {
  if (!clients.size) return;
  const f = JSON.stringify({ ch: 'status', ...statusPayload() });
  for (const c of clients) sendRaw(c, f);
}, 5000);

setInterval(() => {
  const now = Date.now();
  const f = JSON.stringify({ ch: 'ping', t: now });
  for (const c of clients) {
    if (now - c.lastPong > 45000) { c.ws.terminate(); continue; }
    sendRaw(c, f);
    try { c.ws.ping(); } catch { /* closed */ }
  }
}, 15000);

// ---------------- start ----------------
await Promise.all([refreshSummaries(), markets.start()]);
setInterval(refreshSummaries, 1000).unref();
startWorker();
startBackfill();
mbo.start();
server.listen(CONFIG.port, CONFIG.host, () => log(`[main] Gravity Chart on http://${CONFIG.host}:${server.address().port} web=${CONFIG.webDir} data=${CONFIG.dataDir}`));
server.on('error', (e) => { log('[main] listen error', e); process.exit(1); });

function shutdown(sig) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`[main] ${sig}: shutting down`);
  markets.close();
  mbo.close();
  history.close().catch((e) => log('[main] history shutdown', e.message));
  try { if (backfill) backfill.kill('SIGTERM'); } catch { /* gone */ }
  try { if (worker) { worker.postMessage({ type: 'shutdown' }); setTimeout(() => { try { worker && worker.terminate(); } catch { /* gone */ } }, 1200); } } catch { /* gone */ }
  for (const c of clients) try { c.ws.close(1001, 'server restart'); } catch { /* closed */ }
  server.close();
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
