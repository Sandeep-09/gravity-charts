// Thread that runs the order-by-order engine: one recording reader per CME contract, one estimator per NSE
// symbol, their database, and answers to queries. Everything it needs from the live path arrives as copies.
import os from 'node:os';
import path from 'node:path';
import { parentPort } from 'node:worker_threads';
import { CONFIG, tickOf, rootOf } from '../config.js';
import { isDhan } from '../registry.js';
import { activeContracts } from '../probe.js';
import { mboSettings } from './settings.js';
import { MboStream } from './stream.js';
import { MboReader } from './reader.js';
import { EstimateEngine } from './estimate.js';
import { MboStore } from './store.js';
import { queueView } from './queue.js';
import { depthView, liquidityView } from './depth.js';
import { alertsView } from './alerts.js';

// On Linux this lowers only the calling thread, so live ingest wins when the CPU is short.
if (process.platform === 'linux') { try { os.setPriority(0, Math.min(19, os.getPriority(0) + 5)); } catch { /* not allowed */ } }

const errors = [];
function logErr(where, e) {
  errors.push(`${new Date().toISOString()} ${where}: ${e?.message || e}`);
  if (errors.length > 10) errors.shift();
  console.error(`[mbo] ${errors.at(-1)}`);
}
const post = (m) => parentPort.postMessage(m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let overrides = {};
if (CONFIG.mboSettings) { try { overrides = JSON.parse(CONFIG.mboSettings); } catch (e) { logErr('GC_MBO_SETTINGS', e); } }

const store = new MboStore(path.join(CONFIG.dataDir, 'mbo.db'), { retentionMs: CONFIG.mboRetentionDays * 86400e3 });
const readers = new Map();      // contract -> {reader, stream, settings}
const estimators = new Map();   // sym -> {engine, settings}
let interest = new Set();
let out = new Map();            // sym -> events waiting for clients
let received = 0, acked = 0, stopping = false;

function announce(sym, e, live = true) {
  store.event(sym, e);
  if (!live || !interest.has(sym)) return;
  let q = out.get(sym);
  if (!q) out.set(sym, (q = new Map()));
  q.set(e.id, e);               // the newest state of an event is enough
}

// ---------------- CME recordings ----------------
function follow(contract) {
  const settings = mboSettings(rootOf(contract), overrides);
  let reader = null;
  const stream = new MboStream({
    tick: tickOf(contract), settings,
    onEvent: (e) => announce(contract, e, !reader?.replaying),
    onColumn: (c) => store.flow(contract, c, false),
  });
  reader = new MboReader({ contract, stream, saved: store.kv(`follow:${contract}`), log: (m) => console.log(`[mbo] ${contract} ${m}`) });
  const f = { reader, stream, settings, stopped: false, failures: 0 };
  readers.set(contract, f);
  (async () => {
    while (!f.stopped && !stopping) {
      let more = false;
      try { more = await reader.step(); if (more) f.failures = 0; }
      catch (e) {
        logErr(`follow ${contract}`, e);
        try { reader.fail(); } catch (x) { logErr(`reset ${contract}`, x); }
        await sleep(Math.min(60000, 1000 * 2 ** Math.min(6, f.failures++)));
      }
      await (more ? new Promise((r) => setImmediate(r)) : sleep(CONFIG.pollMs));
    }
    reader.close();
  })();
}

function discover() {
  const wanted = new Set(Object.values(activeContracts()).filter((c) => !isDhan(c)));
  for (const c of wanted) if (!readers.has(c)) follow(c);
  for (const [c, f] of readers) if (!wanted.has(c)) { f.stopped = true; readers.delete(c); }
}

// ---------------- NSE copies ----------------
function estimator(sym) {
  let x = estimators.get(sym);
  if (!x) {
    const settings = mboSettings(rootOf(sym), overrides);
    x = { settings, engine: new EstimateEngine({ settings, onEvent: (e) => announce(sym, e), onColumn: (c) => store.flow(sym, c, true) }) };
    estimators.set(sym, x);
  }
  return x.engine;
}

function feed(m) {
  const eng = estimator(m.sym);
  if (m.kind === 'book') eng.book(m.book, m.at);
  else if (m.kind === 'trades') {
    const inv = 1 / tickOf(m.sym);
    for (const [ts, price, size, side] of m.rows) eng.trade({ ts, pt: Math.round(price * inv), size, side }, m.at);
  } else eng.reset('gap', m.at);
}

// ---------------- queries ----------------
const engineOf = (sym) => readers.get(sym)?.stream.engine || estimators.get(sym)?.engine || null;
const settingsOf = (sym) => (readers.get(sym) || estimators.get(sym))?.settings || mboSettings(rootOf(sym), overrides);

function flowNow(sym) {
  const e = engineOf(sym), s = settingsOf(sym);
  if (!e) return { t: null, windows: s.flowWindowsMs, b: [], a: [] };
  const [lo, hi] = e.nearTouch();
  return { t: e.now || null, windows: s.flowWindowsMs, ...e.flow.rows(lo, hi) };
}

function symbolStatus(sym) {
  const f = readers.get(sym), e = engineOf(sym);
  return {
    symbol: sym, ready: !!e?.known, lastEventMs: e?.now || null, lastReset: e?.lastReset || null, counts: e?.counts || null,
    flowOverflow: e?.flow.overflow ?? 0,
    ...(f ? { orders: e.orders.size, levels: e.bids.size + e.asks.size, lossy: e.lossy, large: e.large?.map.size ?? 0, filters: e.depth.map.size, ...(e.stops ? { stops: { ...e.stops.counts, idsInOrder: e.stops.ids.ordered } } : {}), folder: f.reader.folder?.folder ?? null, readBehindBytes: f.reader.behind(),
      stream: f.stream.stats, seqGapsIgnored: f.stream.ignoreSeqGaps, lastError: f.stream.lastError ?? null } : { estimate: true }),
  };
}

const OPS = {
  events: (a) => { flush(); return store.events(a); },
  flowHistory: (a) => { flush(); return { cols: store.flowHistory(a) }; },
  flow: ({ sym }) => flowNow(sym),
  state: ({ sym }) => { const s = symbolStatus(sym); return { ready: s.ready, lastReset: s.lastReset, flow: flowNow(sym) }; },
  settings: ({ sym }) => settingsOf(sym),
  view: ({ sym, type, args }) => { const e = engineOf(sym); return e ? VIEWS[type](e, args) : { t: null, ready: false }; },
  viewHistory: ({ sym, type, args, ...range }) => {
    const e = engineOf(sym), f = e?.depth.use(type, args), key = type === 'depth' ? 'cols' : 'points';
    if (!f) return { recording: false, reason: e ? 'All places for size filters are in use; close another one first.' : 'No data for this symbol yet.', since: null, [key]: [] };
    return { recording: true, since: f.since, [key]: type === 'depth' ? e.depth.depth(f, range) : e.depth.points(f, range) };
  },
  strong: ({ sym }) => { const e = engineOf(sym); return { t: e?.now || null, ready: !!e?.known, levels: e?.strong?.list(e.now) || [] }; },
  large: ({ sym }) => { const e = engineOf(sym); return { t: e?.now || null, ready: !!e?.known, orders: e?.large?.list() || [] }; },
  status: () => ({
    symbols: [...readers.keys(), ...estimators.keys()].map(symbolStatus), errors,
    store: { queued: store.queue.length, dropped: store.dropped, retentionDays: CONFIG.mboRetentionDays, maxRows: store.maxRows },
    memory: { heapMB: Math.round(process.memoryUsage().heapUsed / 1048576), limitMB: CONFIG.mboHeapMb },
  }),
};

// ---------------- views: computed only while asked for ----------------
const VIEWS = { queue: queueView, depth: depthView, liquidity: liquidityView, alerts: alertsView };
let live = new Map();           // sym + key -> {sym, key, type, args, sent, at}
function setViews(list) {
  const next = new Map();
  for (const v of list) { const k = `${v.sym} ${v.key}`; next.set(k, live.get(k) || { ...v, sent: null, at: 0 }); }
  live = next;
}
function pushViews() {
  const now = Date.now();
  for (const v of live.values()) {
    const e = engineOf(v.sym);
    if (!e || now - v.at < (SLOW.has(v.type) ? 1000 : settingsOf(v.sym).viewPushMs) - 20) continue;
    v.at = now;
    if (RECORDED.has(v.type)) e.depth.use(v.type, v.args, now);
    const data = VIEWS[v.type](e, v.args), body = JSON.stringify({ ...data, t: 0 });
    if (body === v.sent) continue;                       // nothing but the clock changed
    v.sent = body;
    post({ type: 'view', sym: v.sym, key: v.key, view: v.type, args: v.args, data });
  }
}
const SLOW = new Set(['liquidity', 'alerts']);
const RECORDED = new Set(['depth', 'liquidity']);

function flush() {
  const kv = {};
  for (const [c, f] of readers) { const p = f.reader.progress(); if (p) kv[`follow:${c}`] = p; }
  try { store.flush(Object.keys(kv).length ? kv : null); } catch (e) { logErr('store', e); }
}

parentPort.on('message', (m) => {
  try {
    if (m.type === 'feed') { received++; return feed(m); }
    if (m.type === 'interest') { interest = new Set(m.syms); for (const s of out.keys()) if (!interest.has(s)) out.delete(s); return; }
    if (m.type === 'views') return setViews(m.list);
    if (m.type === 'query') return post({ type: 'res', id: m.id, data: OPS[m.op](m.args || {}) });
    if (m.type === 'shutdown') { stopping = true; flush(); store.close(); process.exit(0); }
  } catch (e) {
    logErr(m.type === 'feed' ? `estimate ${m.sym}` : m.type, e);
    if (m.type === 'feed') estimators.delete(m.sym);     // start that symbol clean
    if (m.type === 'query') post({ type: 'res', id: m.id, error: String(e.message || e) });
  }
});

const every = (ms, name, fn) => setInterval(() => { if (stopping) return; try { fn(); } catch (e) { logErr(name, e); } }, ms);
every(2000, 'discover', discover);
every(1000, 'store', flush);
every(100, 'push', () => {
  if (received !== acked) { post({ type: 'ack', n: received }); acked = received; }
  if (!out.size) return;
  for (const [sym, q] of out) post({ type: 'events', sym, events: [...q.values()] });
  out = new Map();
});
every(50, 'views', pushViews);
every(5000, 'filters', () => { const now = Date.now(); for (const x of [...readers.values()].map((f) => f.stream.engine).concat([...estimators.values()].map((v) => v.engine))) { x.depth.expire(now); x.tradeWin.expire(now); } });
every(250, 'clock', () => { const now = Date.now(); for (const x of estimators.values()) x.engine.clock(now); });
every(mboSettings('', overrides).flowPushMs || 1000, 'flow', () => { for (const sym of interest) if (engineOf(sym)?.known) post({ type: 'flow', sym, flow: flowNow(sym) }); });
let pruneAt = 0;
every(5000, 'retention', () => { if (Date.now() < pruneAt) return; if (!store.retain()) pruneAt = Date.now() + 3600e3; });
discover();
post({ type: 'ready' });
