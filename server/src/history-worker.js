import { isDhan, rootOf } from './registry.js';
import { parentPort, workerData } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG } from './config.js';
import { openDb } from './db.js';
import { Queries } from './queries.js';
import { tickOf } from './config.js';
import { downsample } from './heat.js';
import { sessionStart } from './time.js';
import { TodayLvn, binFor, LVN_TD, LVN_MAXW } from './lvn-td.js';

const db = openDb({ file: workerData.file, readOnly: true });
const q = new Queries(db, tickOf);
const heatRing = new Map();
const version = db.prepare('PRAGMA data_version');
let lastVersion = null;
// Bound encoded history caching by bytes as well as entries. Any commit invalidates it,
// including late backfill corrections to previously closed bars.
const barCache = new Map();
let cacheBytes = 0;
// Strong ETag (content hash), computed here so the main thread never hashes large bodies.
function sendBody(id, body) {
  const etag = `"${createHash('sha1').update(body).digest('base64url')}"`;
  parentPort.postMessage({ id, body, etag }, [body.buffer]);
}

function heatmapResult(sym, a) {
  const cols = new Map(q.heatRaw(sym, a.from, a.to).map((c) => [c.t, c]));
  for (const c of heatRing.get(sym)?.values() || []) if (c.t >= a.from && c.t <= a.to) cols.set(c.t, c);
  return { symbol: sym, tick: tickOf(sym), res: a.resMs,
    cols: downsample([...cols.values()].sort((x, y) => x.t - y.t), a.resMs, a.lo, a.hi) };
}

// Today's LVN zones (MotiveWave LVN Zones rules), one engine per symbol and session, advanced on each request.
const lvnEngines = new Map();
const firstTradeStmt = db.prepare('SELECT ts, price FROM trades WHERE sym=? AND ts>=? ORDER BY ts LIMIT 1');
firstTradeStmt.setReturnArrays(true);
// The row size comes from the prior 10 sessions' ranges, but retention prunes the oldest of them.
// Keep each finished, still-intact session's range (ticks) in a small file and prefer it over the DB.
const RANGES_FILE = path.join(path.dirname(workerData.file), 'lvn-session-ranges.json');
let savedRanges = null;
function priorRanges(sym, tick, start, now) {
  if (!savedRanges) { try { savedRanges = JSON.parse(fs.readFileSync(RANGES_FILE, 'utf8')); } catch { savedRanges = {}; } }
  const mine = savedRanges[sym] || (savedRanges[sym] = {});
  const intactFrom = now - (CONFIG.retentionDays - 1) * 86400e3;
  let changed = false;
  const fromDb = new Map();
  for (const b of q.bars({ sym, tf: 86400, from: null, to: start - 1, limit: LVN_TD.compDays + 6, fp: false })) {
    if (b.t >= start || !(b.v > 0)) continue;
    const r = Math.round(b.h / tick) - Math.round(b.l / tick);
    fromDb.set(b.t, r);
    if (b.t >= intactFrom && b.t + 23 * 3600e3 <= now && mine[b.t] !== r) { mine[b.t] = r; changed = true; }
  }
  if (changed) {
    try { const tmp = RANGES_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(savedRanges)); fs.renameSync(tmp, RANGES_FILE); } catch {}
  }
  const starts = [...new Set([...fromDb.keys(), ...Object.keys(mine).map(Number)])].filter((t) => t < start).sort((a, b) => a - b);
  return starts.slice(-LVN_TD.compDays).map((t) => mine[t] ?? fromDb.get(t));
}

function lvnResult(sym, at, now) {
  const tick = tickOf(sym), start = sessionStart(at, sym), end = start + 23 * 3600e3;
  const key = `${sym}:${start}`;
  let e = lvnEngines.get(key);
  if (!e) {
    const ranges = priorRanges(sym, tick, start, now);
    e = new TodayLvn({ start, end, bin: binFor(ranges), tick, maxWidthTicks: LVN_MAXW[rootOf(sym)] ?? 30 });
    e.priorSessions = ranges.length;
    lvnEngines.set(key, e);
    while (lvnEngines.size > 12) lvnEngines.delete(lvnEngines.keys().next().value);
  }
  e.advance({
    firstTradeAtOrAfter: (ts) => { const r = firstTradeStmt.get(sym, ts); return r ? { ts: r[0], price: r[1] } : null; },
    addVolume: (map, from, to) => { for (const [pt, x] of q.fpRange(sym, from, to)) map.set(pt, (map.get(pt) || 0) + x[0] + x[1]); },
  }, now);
  return { symbol: sym, tick, now, priorSessions: e.priorSessions, ...e.toJSON() };
}

/** One-shot chart bootstrap: bars (with footprint), session profile, big trades and a heatmap slice. */
function initResult(a) {
  const { sym } = a;
  return {
    symbol: sym, tick: tickOf(sym), tf: a.tf,
    bars: { symbol: sym, tick: tickOf(sym), tf: a.tf, bars: q.bars({ sym, tf: a.tf, from: null, to: a.to, limit: a.limit, fp: true }) },
    profile: { symbol: sym, tick: tickOf(sym), from: a.profile.from, to: a.profile.to, ...q.profile({ sym, ...a.profile }) },
    bigtrades: { symbol: sym, from: a.big.from, to: a.big.to, min: a.big.min, trades: q.bigtrades({ sym, ...a.big }) },
    heatmap: { from: a.heat.from, to: a.heat.to, ...heatmapResult(sym, a.heat) },
  };
}

parentPort.on('message', (m) => {
  if (m.type === 'heat') {
    let cols = heatRing.get(m.sym);
    if (!cols) heatRing.set(m.sym, (cols = new Map()));
    cols.set(m.col.t, m.col);
    if (cols.size > 300) cols.delete(Math.min(...cols.keys()));
    return;
  }
  const { id, op, args } = m;
  try {
    const currentVersion = version.get().data_version;
    if (currentVersion !== lastVersion) { q.heatCache.clear(); barCache.clear(); cacheBytes = 0; lastVersion = currentVersion; }
    if (op === 'summaries') {
      const data = Object.fromEntries(args.symbols.map((sym) => [sym, {
        last: q.lastTrade(sym), prev: q.priceBefore(sym, isDhan(sym) ? sessionStart(args.now || Date.now(), sym) : args.sessionOpen), day: q.daySums(sym, isDhan(sym) ? sessionStart(args.now || Date.now(), sym) : args.sessionOpen),
      }]));
      parentPort.postMessage({ id, data });
      return;
    }
    const cacheKey = op === 'bars' && args.to < Date.now() - 2 * args.tf * 1000 - 60000 ? JSON.stringify(args) : null;
    if (cacheKey && barCache.has(cacheKey)) {
      const cached = barCache.get(cacheKey);
      barCache.delete(cacheKey); barCache.set(cacheKey, cached);
      sendBody(id, cached.slice());
      return;
    }
    let result;
    const { sym } = args;
    switch (op) {
      case 'bars': result = { symbol: sym, tick: tickOf(sym), tf: args.tf, bars: q.bars(args) }; break;
      case 'trades': result = { symbol: sym, trades: q.trades(args) }; break;
      case 'bigtrades': result = { symbol: sym, trades: q.bigtrades(args) }; break;
      case 'profile': result = { symbol: sym, tick: tickOf(sym), ...q.profile(args) }; break;
      case 'heatmap': result = heatmapResult(sym, args); break;
      case 'init': result = initResult(args); break;
      case 'lvn': result = lvnResult(sym, args.at, args.now); break;
      default: throw new Error(`unknown history query ${op}`);
    }
    // JSON encoding can be expensive too; transfer its bytes, not a large object tree.
    const body = new TextEncoder().encode(JSON.stringify(result));
    if (cacheKey && body.byteLength <= 32 * 1024 * 1024) {
      barCache.set(cacheKey, body.slice()); cacheBytes += body.byteLength;
      while (barCache.size > 16 || cacheBytes > 32 * 1024 * 1024) {
        const oldest = barCache.keys().next().value;
        cacheBytes -= barCache.get(oldest).byteLength; barCache.delete(oldest);
      }
    }
    sendBody(id, body);
  } catch (e) { parentPort.postMessage({ id, error: String(e.message || e) }); }
});

parentPort.postMessage({ type: 'ready' });
