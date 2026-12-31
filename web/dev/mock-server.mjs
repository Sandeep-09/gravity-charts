#!/usr/bin/env node
// Gravity Chart — development mock of the server contract (CONTRACT.md).
// Serves web/ plus /api/* and /ws with synthetic but realistic NQ / GC data:
// random-walk trades with aggressor sides, aggressor sweeps (big trades), an L3-ish book and heatmap columns.
//
//   node web/dev/mock-server.mjs            -> http://127.0.0.1:8792
//   PORT=8800 DAYS=3 node web/dev/mock-server.mjs
//   UPSTREAM=127.0.0.1:8791 PORT=8793 node web/dev/mock-server.mjs   -> serve local web/ with the REAL api/ws (proxy)
import http from 'node:http';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { watchlistRows } from './mock-watchlist.mjs';
import { handleAgentsRequest } from './mock-agents.mjs';
import {
  resolveMboSymbol,
  mboCapabilities,
  mboEvents,
  mboFlow,
  mboFlowHistory,
  mboSettings,
  mboStatus,
  mboInitialFrame,
  mboFlowFrame,
  mboLiveEvents,
} from './mock-mbo.mjs';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = +(process.env.PORT || 8792);
const DAYS = +(process.env.UPSTREAM ? 0 : (process.env.DAYS || 3));
const UPSTREAM = process.env.UPSTREAM || '';

// ---------------------------------------------------------------- time helpers (same rules as the client)
const dtfCache = new Map();
const offCache = new Map();
function tzOffset(tz, ts) {
  const key = tz + '|' + Math.floor(ts / 3600000);
  let v = offCache.get(key);
  if (v !== undefined) return v;
  let f = dtfCache.get(tz);
  if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }); dtfCache.set(tz, f); }
  const p = {}; for (const x of f.formatToParts(new Date(Math.floor(ts / 3600000) * 3600000))) p[x.type] = +x.value;
  v = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ts / 3600000) * 3600000;
  offCache.set(key, v); return v;
}
const DAY = 86400000;
function sessionStart(ts) {
  const off = tzOffset('America/New_York', ts);
  const local = ts + off;
  let open = Math.floor(local / DAY) * DAY + 18 * 3600000;
  if (local < open) open -= DAY;
  return open - off;
}
function barTime(ts, tf) { return tf >= 86400 ? sessionStart(ts) : Math.floor(ts / (tf * 1000)) * tf * 1000; }
function etHour(ts) { const l = ts + tzOffset('America/New_York', ts); return ((l % DAY) + DAY) % DAY / 3600000; }

// ---------------------------------------------------------------- deterministic RNG + noise
function mulberry(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function hash2(a, b) { let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }

// ---------------------------------------------------------------- symbols
const SYMS = {
  NQ: { symbol: 'NQZ6', root: 'NQ', name: 'E-mini Nasdaq-100', exchange: 'CME', tick: 0.25, pointValue: 20, decimals: 2, base: 30000, volTicks: 1.0, rate: 4.0, bigMin: 50, rth: ['09:30', '16:00'] },
  GC: { symbol: 'GCZ6', root: 'GC', name: 'Gold', exchange: 'COMEX', tick: 0.1, pointValue: 100, decimals: 1, base: 4125, volTicks: 0.9, rate: 1.6, bigMin: 30, rth: ['08:20', '13:30'] },
};

class Market {
  constructor(cfg, seed) {
    Object.assign(this, cfg);
    this.rng = mulberry(seed);
    this.ts = []; this.pt = []; this.sz = []; this.sd = []; this.agg = []; this.oid = [];
    this.p = Math.round(cfg.base / cfg.tick);
    this.drift = 0;
    this.nextAgg = 1000000 + seed * 1000; this.nextOid = 5000000 + seed * 100000;
    this.cursor = Date.now() - DAYS * DAY;
    this.prevClose = null;
  }
  open(ts) { const h = etHour(ts); return !(h >= 17 && h < 18); }
  intensity(ts) {
    const h = etHour(ts);
    const [rs, re] = this.rth.map(s => +s.slice(0, 2) + +s.slice(3) / 60);
    if (h >= rs && h < re) return (h - rs < 0.75 ? 2.6 : 1.4);
    if (h >= 3 && h < rs) return 0.8;
    return 0.35;
  }
  push(ts, pt, sz, sd, agg, oid) { this.ts.push(ts); this.pt.push(pt); this.sz.push(sz); this.sd.push(sd); this.agg.push(agg); this.oid.push(oid); }
  // generate trades up to time `until` (ms)
  generate(until) {
    const r = this.rng;
    let t = this.cursor;
    while (true) {
      const lam = this.rate * this.intensity(t); // trades per second
      t += Math.max(1, -Math.log(1 - r()) / lam * 1000);
      if (t >= until) break;
      if (!this.open(t)) { continue; }
      // slow drifting trend + mean reversion
      if (r() < 0.002) this.drift = (r() - 0.5) * 0.12;
      const meanRev = (Math.round(this.base / this.tick) - this.p) * 0.000004;
      const up = 0.5 + this.drift + meanRev;
      const ts = Math.floor(t);
      if (r() < 0.0025 * this.intensity(t)) {
        // aggressive sweep: one aggressor id, several fills, maybe across levels
        const side = r() < up ? 1 : -1;
        const total = Math.round(this.bigMin * (0.6 + r() * r() * 4));
        const fills = 2 + Math.floor(r() * 7);
        const agg = this.nextAgg++;
        let left = total;
        for (let k = 0; k < fills && left > 0; k++) {
          const s = k === fills - 1 ? left : Math.max(1, Math.round(left * (0.2 + r() * 0.5)));
          left -= s;
          this.push(ts, side > 0 ? this.p + 1 : this.p, s, side, agg, this.nextOid++);
          if (r() < 0.35) this.p += side;
        }
        continue;
      }
      const vt = this.volTicks;
      const mv = r();
      let step = 0;
      if (mv < 0.22 * vt) step = r() < up ? 1 : -1;
      this.p += step;
      const side = step > 0 ? 1 : step < 0 ? -1 : (r() < up ? 1 : -1);
      let sz = 1; while (r() < 0.45 && sz < 40) sz += 1 + Math.floor(r() * 3);
      const agg = r() < 0.3 ? 0 : this.nextAgg++;
      this.push(ts, side > 0 ? this.p + 1 : this.p, sz, side, agg, this.nextOid++);
    }
    this.cursor = until;
  }
  idxAt(ts) { // first index with ts >= ts
    let lo = 0, hi = this.ts.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (this.ts[m] < ts) lo = m + 1; else hi = m; }
    return lo;
  }
  priceAt(ts) { const i = this.idxAt(ts + 1) - 1; return i >= 0 ? this.pt[Math.max(0, i)] : this.p; }
  // synthetic resting liquidity at level pt, time ts
  levelSize(pt, ts, mid) {
    const slow = Math.floor(ts / 45000);
    const a = hash2(pt, slow), b = hash2(pt, slow + 1);
    const f = (ts / 45000) - slow;
    let n = a * (1 - f) + b * f;
    let size = 2 + n * n * 22;
    const d = Math.abs(pt - mid);
    if (d < 3) size *= 0.5;
    const wallStep = this.root === 'NQ' ? 40 : 50;
    if (pt % wallStep === 0) size += 90 + 160 * hash2(pt, Math.floor(ts / 600000));
    else if (pt % (wallStep / 4) === 0) size += 25 * hash2(pt * 7, Math.floor(ts / 300000));
    if (hash2(pt * 13, Math.floor(ts / 180000)) > 0.985) size += 120; // transient big order
    size *= 1 + Math.min(d, 200) / 120;
    return Math.round(size);
  }
  book(ts, depth, orders) {
    const mid = this.priceAt(ts);
    const bids = [], asks = [];
    for (let k = 0; k < depth; k++) {
      const bp = mid - k, ap = mid + 1 + k;
      const bs = this.levelSize(bp, ts, mid), as = this.levelSize(ap, ts, mid);
      const b = [bp, bs, Math.max(1, Math.ceil(bs / 6))];
      const a = [ap, as, Math.max(1, Math.ceil(as / 6))];
      if (orders) { b.push(splitOrders(bs, bp)); a.push(splitOrders(as, ap)); }
      bids.push(b); asks.push(a);
    }
    return { bids, asks, mid };
  }
  heatCol(t, lo, hi) {
    const mid = this.priceAt(t);
    const b = [], a = [];
    const from = Math.max(lo ?? -Infinity, mid - 400), to = Math.min(hi ?? Infinity, mid + 401);
    for (let p = Math.ceil(from); p <= to; p++) {
      const s = this.levelSize(p, t, mid);
      if (p <= mid) b.push([p, s]); else a.push([p, s]);
    }
    return { t, b, a };
  }
  meta() {
    const n = this.ts.length;
    const last = n ? this.pt[n - 1] : this.p;
    const now = Date.now();
    const ss = sessionStart(now);
    let dv = 0; for (let i = this.idxAt(now - DAY); i < n; i++) dv += this.sz[i];
    if (this.prevClose == null) { const j = this.idxAt(ss) - 1; this.prevClose = j >= 0 ? this.pt[j] * this.tick : last * this.tick; }
    return {
      symbol: this.symbol, root: this.root, name: this.name, exchange: this.exchange, tick: this.tick, pointValue: this.pointValue,
      decimals: this.decimals, live: true, lastPrice: +(last * this.tick).toFixed(this.decimals), lastTs: n ? this.ts[n - 1] : now,
      prevClose: +this.prevClose.toFixed(this.decimals), dayVolume: dv,
      session: { tz: 'America/New_York', open: '18:00', close: '17:00', rthOpen: this.rth[0], rthClose: this.rth[1] },
    };
  }
}
function splitOrders(size, seed) {
  const out = []; let left = size, k = 0;
  while (left > 0 && k < 30) { const q = Math.min(left, 1 + Math.floor(hash2(seed, k) * 12)); out.push([9000000 + seed * 31 + k, q]); left -= q; k++; }
  return out;
}

const markets = { NQ: new Market(SYMS.NQ, 7), GC: new Market(SYMS.GC, 11) };
const t0 = Date.now();
for (const m of Object.values(markets)) m.generate(Date.now());
console.log(`[mock] generated ${Object.values(markets).map(m => m.root + ':' + m.ts.length).join(' ')} trades in ${Date.now() - t0} ms`);

function resolve(sym) {
  if (!sym) return markets.NQ;
  const s = String(sym).toUpperCase();
  if (markets[s]) return markets[s];
  for (const m of Object.values(markets)) if (m.symbol === s) return m;
  return null;
}

// ---------------------------------------------------------------- API
function bars(m, q) {
  const tf = +(q.tf || 300);
  const limit = Math.min(5000, +(q.limit || 500));
  const fp = q.fp === '1';
  const to = q.to ? +q.to : Date.now() + 1;
  const from = q.from ? +q.from : null;
  // walk backwards from `to` collecting bars
  const end = m.idxAt(to);
  let start;
  if (from != null) start = m.idxAt(from);
  else {
    // find start index such that we have `limit` bars
    let i = end - 1, count = 0, cur = null;
    while (i >= 0) { const bt = barTime(m.ts[i], tf); if (bt !== cur) { count++; if (count > limit) break; cur = bt; } i--; }
    start = i + 1;
  }
  const out = [];
  let b = null, fpm = null;
  const flush = () => { if (b) { if (fp) b.fp = [...fpm.entries()].sort((x, y) => x[0] - y[0]).map(([p, v]) => [p, v[0], v[1]]); out.push(b); } };
  for (let i = start; i < end; i++) {
    const t = barTime(m.ts[i], tf), price = +(m.pt[i] * m.tick).toFixed(m.decimals), s = m.sz[i], sd = m.sd[i];
    if (!b || b.t !== t) { flush(); b = { t, o: price, h: price, l: price, c: price, v: 0, bv: 0, sv: 0, n: 0 }; fpm = new Map(); }
    if (price > b.h) b.h = price; if (price < b.l) b.l = price; b.c = price;
    b.v += s; b.n++; if (sd > 0) b.bv += s; else b.sv += s;
    if (fp) { let e = fpm.get(m.pt[i]); if (!e) fpm.set(m.pt[i], e = [0, 0]); e[sd > 0 ? 1 : 0] += s; }
  }
  flush();
  return { symbol: m.symbol, tick: m.tick, tf, bars: out };
}
function trades(m, q) {
  const from = q.from ? +q.from : Date.now() - 60000, to = q.to ? +q.to : Date.now() + 1;
  const limit = Math.min(50000, +(q.limit || 5000));
  const out = [];
  for (let i = m.idxAt(from), e = m.idxAt(to); i < e && out.length < limit; i++)
    out.push([m.ts[i], +(m.pt[i] * m.tick).toFixed(m.decimals), m.sz[i], m.sd[i], m.agg[i], m.oid[i]]);
  return { symbol: m.symbol, trades: out };
}
// MotiveWave AggregateFilter rules (CONTRACT.md)
function bigtradesFrom(m, i0, i1, min) {
  const g1 = [];
  for (let i = i0; i < i1; i++) {
    const last = g1[g1.length - 1];
    if (last && m.agg[i] !== 0 && last.agg === m.agg[i]) { last.sz += m.sz[i]; last.pv += m.pt[i] * m.sz[i]; last.t = m.ts[i]; last.fills++; last.oid = m.oid[i]; continue; }
    g1.push({ t0: m.ts[i], t: m.ts[i], sd: m.sd[i], p: m.pt[i], sz: m.sz[i], pv: m.pt[i] * m.sz[i], agg: m.agg[i], fills: 1 });
  }
  const g2 = [];
  for (const g of g1) {
    const last = g2[g2.length - 1];
    const gp = Math.round(g.pv / g.sz);
    if (last && last.sd === g.sd && last.p === gp && g.t - last.t0 <= 100) { last.sz += g.sz; last.pv += g.pv; last.t = g.t; last.fills += g.fills; last.agg = g.agg; continue; }
    g2.push({ ...g, p: gp });
  }
  return g2.filter(g => g.sz >= min).map(g => [g.t, +((g.pv / g.sz) * m.tick).toFixed(m.decimals + 2), g.sz, g.sd, g.fills, g.agg]);
}
function bigtrades(m, q) {
  const from = q.from ? +q.from : Date.now() - DAY, to = q.to ? +q.to : Date.now() + 1;
  return { symbol: m.symbol, trades: bigtradesFrom(m, m.idxAt(from), m.idxAt(to), +(q.min || 1)) };
}
function profile(m, q) {
  const from = q.from ? +q.from : sessionStart(Date.now()), to = q.to ? +q.to : Date.now() + 1;
  const va = +(q.va || 0.7);
  const map = new Map(); let total = 0;
  for (let i = m.idxAt(from), e = m.idxAt(to); i < e; i++) { let r = map.get(m.pt[i]); if (!r) map.set(m.pt[i], r = [0, 0]); r[m.sd[i] > 0 ? 1 : 0] += m.sz[i]; total += m.sz[i]; }
  const rows = [...map.entries()].sort((a, b) => a[0] - b[0]).map(([p, r]) => [p, r[0], r[1]]);
  if (!rows.length) return { symbol: m.symbol, tick: m.tick, rows, poc: null, vah: null, val: null, total: 0 };
  let pi = 0; rows.forEach((r, i) => { if (r[1] + r[2] > rows[pi][1] + rows[pi][2]) pi = i; });
  let lo = pi, hi = pi, acc = rows[pi][1] + rows[pi][2];
  while (acc < va * total && (lo > 0 || hi < rows.length - 1)) {
    const below = lo > 0 ? rows[lo - 1][1] + rows[lo - 1][2] : -1, above = hi < rows.length - 1 ? rows[hi + 1][1] + rows[hi + 1][2] : -1;
    if (below >= above) { lo--; acc += below; } else { hi++; acc += above; }
  }
  return { symbol: m.symbol, tick: m.tick, rows, poc: rows[pi][0], vah: rows[hi][0], val: rows[lo][0], total };
}
function heatmap(m, q) {
  const to = q.to ? +q.to : Date.now(), from = q.from ? +q.from : to - 3600000;
  let res = Math.max(1000, +(q.res || 1000));
  while ((to - from) / res > 4000) res *= 2;
  const lo = q.lo != null ? +q.lo : null, hi = q.hi != null ? +q.hi : null;
  const cols = [];
  const first = m.ts.length ? m.ts[0] : to;
  for (let t = Math.floor(Math.max(from, first) / res) * res; t <= to; t += res) {
    if (!m.open(t)) continue;
    cols.push(m.heatCol(t + res / 2, lo, hi)); cols[cols.length - 1].t = t;
  }
  return { symbol: m.symbol, tick: m.tick, res, cols };
}
function status() {
  const out = {};
  for (const m of Object.values(markets)) {
    out[m.root] = { symbol: m.symbol, instance: m.symbol + '-mock', session: 'mock', lastEventAgeMs: Date.now() - (m.ts[m.ts.length - 1] || 0), tradesToday: m.ts.length - m.idxAt(sessionStart(Date.now())), bookLevels: 400, probeDroppedCallbacks: 0, backfill: 'done', errors: [] };
  }
  return { ok: true, mock: true, serverTime: Date.now(), symbols: out };
}
function init(m, q) {
  const now = Date.now();
  const num = (v, d) => {
    if (v == null || v === '') return d;
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
  };
  const tf = num(q.tf, 300);
  const limit = Math.max(1, Math.min(5000, Math.floor(num(q.limit, 500))));
  const to = num(q.to, now);
  const sessOpen = sessionStart(to);
  const profileFrom = num(q.profileFrom, sessOpen);
  const va = num(q.va, 0.7);
  const bigFrom = Math.max(num(q.bigFrom, sessOpen), to - 3 * DAY);
  const min = num(q.min, 1);
  const heatRes = Math.max(1000, num(q.heatRes, 1000));
  const heatFrom = num(q.heatFrom, to - 300 * heatRes);
  const heatQ = { from: String(heatFrom), to: String(to), res: String(heatRes) };
  if (q.heatLo != null && q.heatLo !== '' && Number.isFinite(+q.heatLo)) heatQ.lo = String(+q.heatLo);
  if (q.heatHi != null && q.heatHi !== '' && Number.isFinite(+q.heatHi)) heatQ.hi = String(+q.heatHi);

  const barsRes = bars(m, { tf: String(tf), limit: String(limit), to: String(to + 1), fp: '1' });
  const profRes = profile(m, { from: String(profileFrom), to: String(to + 1), va: String(va) });
  const bigRes = bigtrades(m, { from: String(bigFrom), to: String(to + 1), min: String(min) });
  const heatObj = heatmap(m, heatQ);

  return {
    serverTime: now,
    symbols: Object.values(markets).map(mk => mk.meta()),
    symbol: m.symbol,
    tick: m.tick,
    tf: barsRes.tf,
    bars: barsRes,
    profile: { symbol: profRes.symbol, tick: profRes.tick, from: profileFrom, to, rows: profRes.rows, poc: profRes.poc, vah: profRes.vah, val: profRes.val, total: profRes.total },
    bigtrades: { symbol: bigRes.symbol, from: bigFrom, to, min, trades: bigRes.trades },
    heatmap: { symbol: heatObj.symbol, tick: heatObj.tick, res: heatObj.res, from: heatFrom, to, cols: heatObj.cols },
  };
}

// ---------------------------------------------------------------- HTTP
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8' };
function sendJSON(req, res, obj, code = 200, cacheControl = 'no-store') {
  let body = Buffer.from(JSON.stringify(obj));
  const h = { 'content-type': 'application/json', 'cache-control': cacheControl };
  if (/gzip/.test(req.headers['accept-encoding'] || '') && body.length > 1024) { body = gzipSync(body); h['content-encoding'] = 'gzip'; }
  res.writeHead(code, h); res.end(body);
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const q = Object.fromEntries(url.searchParams);
  try {
    if (UPSTREAM && url.pathname.startsWith('/api/')) {
      const up = http.request({ host: UPSTREAM.split(':')[0], port: +UPSTREAM.split(':')[1], path: req.url, method: req.method, headers: { ...req.headers, host: UPSTREAM } }, r => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
      up.on('error', e => { res.writeHead(502); res.end(String(e)); });
      return req.pipe(up);
    }
    if (url.pathname.startsWith('/api/')) {
      const ep = url.pathname.slice(5);
      if (ep === 'symbols') {
        const list = Object.values(markets).map(mk => {
          const meta = mk.meta();
          return q.caps === '1' ? { ...meta, mbo: resolveMboSymbol(mk.symbol, markets).tools } : meta;
        });
        return sendJSON(req, res, list);
      }
      if (ep === 'status') return sendJSON(req, res, status());
      if (ep === 'watchlist') return sendJSON(req, res, watchlistRows(Date.now()));
      if (ep.startsWith('agents/')) {
        const out = handleAgentsRequest(ep.slice(7), req.method);
        return sendJSON(req, res, out.body, out.status, 'no-store');
      }
      if (ep.startsWith('mbo/')) {
        const now = Date.now();
        if (ep === 'mbo/status') return sendJSON(req, res, mboStatus(markets, now, sessionStart), 200, 'no-store');
        const info = resolveMboSymbol(q.symbol, markets);
        if (ep === 'mbo/capabilities') return sendJSON(req, res, mboCapabilities(info), 200, 'no-store');
        if (ep === 'mbo/events') return sendJSON(req, res, mboEvents(info, q, now, sessionStart), 200, 'no-store');
        if (ep === 'mbo/flow') return sendJSON(req, res, mboFlow(info, now), 200, 'no-store');
        if (ep === 'mbo/flow/history') return sendJSON(req, res, mboFlowHistory(info, q, now), 200, 'no-store');
        if (ep === 'mbo/settings') return sendJSON(req, res, mboSettings(info), 200, 'no-store');
        return sendJSON(req, res, { error: 'not found' }, 404, 'no-store');
      }
      const m = resolve(q.symbol);
      if (!m) return sendJSON(req, res, { error: 'unknown symbol' }, 404);
      if (ep === 'init') return sendJSON(req, res, init(m, q), 200, 'no-cache');
      if (ep === 'bars') return sendJSON(req, res, bars(m, q));
      if (ep === 'trades') return sendJSON(req, res, trades(m, q));
      if (ep === 'bigtrades') return sendJSON(req, res, bigtrades(m, q));
      if (ep === 'profile') return sendJSON(req, res, profile(m, q));
      if (ep === 'heatmap') return sendJSON(req, res, heatmap(m, q));
      if (ep === 'book') { const bk = m.book(Date.now(), Math.min(400, +(q.depth || 50)), q.orders === '1'); return sendJSON(req, res, { symbol: m.symbol, ts: Date.now(), bids: bk.bids, asks: bk.asks }); }
      return sendJSON(req, res, { error: 'not found' }, 404);
    }
    let p = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
    if (p.endsWith('/')) p += 'index.html';
    const file = join(WEB, p);
    if (!file.startsWith(WEB)) { res.writeHead(403); return res.end(); }
    const st = await stat(file).catch(() => null);
    if (!st || !st.isFile()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(await readFile(file));
  } catch (e) { console.error(e); sendJSON(req, res, { error: String(e) }, 500); }
});

// ---------------------------------------------------------------- minimal WebSocket server (RFC 6455, text frames only)
const clients = new Set();
server.on('upgrade', (req, socket, head) => {
  if (new URL(req.url, 'http://x').pathname !== '/ws') return socket.destroy();
  if (UPSTREAM) {
    const up = net.connect(+UPSTREAM.split(':')[1], UPSTREAM.split(':')[0], () => {
      up.write(`${req.method} ${req.url} HTTP/1.1\r\n` + Object.entries({ ...req.headers, host: UPSTREAM }).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n');
      if (head && head.length) up.write(head);
      up.pipe(socket); socket.pipe(up);
    });
    up.on('error', () => socket.destroy()); socket.on('error', () => up.destroy());
    return;
  }
  const key = req.headers['sec-websocket-key'];
  const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  socket.setNoDelay(true);
  const c = { socket, subs: new Map(), mboSubs: new Map(), buf: Buffer.alloc(0), alive: true };
  clients.add(c);
  const send = (obj) => wsSend(c, JSON.stringify(obj));
  c.send = send;
  send({ ch: 'hello', serverTime: Date.now(), symbols: Object.values(markets).map(m => m.meta()) });
  socket.on('data', (d) => {
    c.buf = Buffer.concat([c.buf, d]);
    while (true) {
      const f = parseFrame(c.buf); if (!f) break;
      c.buf = c.buf.subarray(f.len);
      if (f.op === 8) { socket.end(); break; }
      if (f.op === 9) { wsSend(c, f.payload, 10); continue; }
      if (f.op !== 1) continue;
      let msg; try { msg = JSON.parse(f.payload.toString()); } catch { continue; }
      if (msg.op === 'subscribe') {
        const reqChannels = msg.channels || ['trades', 'book', 'heat'];
        const hasMbo = Array.isArray(reqChannels) && reqChannels.includes('mbo');
        const mboInfo = hasMbo || msg.symbol != null ? resolveMboSymbol(msg.symbol, markets) : null;
        if (hasMbo) {
          c.send(mboInitialFrame(mboInfo, Date.now(), sessionStart));
          if (mboInfo.mode !== 'unavailable') c.mboSubs.set(mboInfo.symbol, { info: mboInfo, seq: 0 });
          else c.mboSubs.delete(mboInfo.symbol);
        } else if (mboInfo) {
          c.mboSubs.delete(mboInfo.symbol);
        }
        const m = resolve(msg.symbol);
        if (!m) continue;
        const chSet = new Set(reqChannels);
        if (chSet.has('trades') || chSet.has('book') || chSet.has('heat') || !hasMbo) {
          c.subs.set(m.root, { channels: chSet, depth: Math.min(400, msg.depth || 100), cursor: m.ts.length });
        } else {
          c.subs.delete(m.root);
        }
      } else if (msg.op === 'unsubscribe') {
        if (msg.symbol != null) c.mboSubs.delete(resolveMboSymbol(msg.symbol, markets).symbol);
        const m = resolve(msg.symbol);
        if (m) c.subs.delete(m.root);
      }
    }
  });
  const drop = () => { clients.delete(c); c.alive = false; };
  socket.on('close', drop); socket.on('error', drop);
});
function parseFrame(b) {
  if (b.length < 2) return null;
  const op = b[0] & 15, masked = b[1] & 128; let len = b[1] & 127, off = 2;
  if (len === 126) { if (b.length < 4) return null; len = b.readUInt16BE(2); off = 4; }
  else if (len === 127) { if (b.length < 10) return null; len = Number(b.readBigUInt64BE(2)); off = 10; }
  const mk = masked ? b.subarray(off, off + 4) : null; if (masked) off += 4;
  if (b.length < off + len) return null;
  const payload = Buffer.from(b.subarray(off, off + len));
  if (mk) for (let i = 0; i < payload.length; i++) payload[i] ^= mk[i & 3];
  return { op, payload, len: off + len };
}
function wsSend(c, data, op = 1) {
  if (!c.alive) return;
  const p = Buffer.isBuffer(data) ? data : Buffer.from(data);
  let h;
  if (p.length < 126) { h = Buffer.from([128 | op, p.length]); }
  else if (p.length < 65536) { h = Buffer.alloc(4); h[0] = 128 | op; h[1] = 126; h.writeUInt16BE(p.length, 2); }
  else { h = Buffer.alloc(10); h[0] = 128 | op; h[1] = 127; h.writeBigUInt64BE(BigInt(p.length), 2); }
  c.socket.write(Buffer.concat([h, p]));
}

// ---------------------------------------------------------------- live loop
let tick = 0;
const liveTimer = setInterval(() => {
  const now = Date.now();
  for (const m of Object.values(markets)) m.generate(now);
  tick++;
  for (const c of clients) {
    for (const [root, sub] of c.subs) {
      const m = markets[root];
      if (sub.channels.has('trades') && sub.cursor < m.ts.length) {
        const data = [];
        for (let i = sub.cursor; i < m.ts.length; i++) data.push([m.ts[i], +(m.pt[i] * m.tick).toFixed(m.decimals), m.sz[i], m.sd[i], m.agg[i], m.oid[i]]);
        c.send({ ch: 'trades', symbol: m.symbol, data });
      }
      sub.cursor = m.ts.length;
      if (sub.channels.has('book') && tick % 2 === 0) { const bk = m.book(now, sub.depth, false); c.send({ ch: 'book', symbol: m.symbol, ts: now, bids: bk.bids, asks: bk.asks }); }
      if (sub.channels.has('heat') && tick % 20 === 0) { const col = m.heatCol(now, null, null); c.send({ ch: 'heat', symbol: m.symbol, t: Math.floor(now / 1000) * 1000, b: col.b, a: col.a }); }
    }
    if (c.mboSubs.size) {
      for (const sub of c.mboSubs.values()) {
        if (tick % 4 === 0) c.send({ ch: 'mbo', symbol: sub.info.symbol, events: mboLiveEvents(sub.info, sub.seq++, now) });
        if (tick % 20 === 0) c.send(mboFlowFrame(sub.info, now));
      }
    }
    if (tick % 100 === 0) c.send({ ch: 'status', ...status() });
    if (tick % 300 === 0) c.send({ ch: 'ping', t: now });
  }
}, 50);

server.on('close', () => clearInterval(liveTimer));
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    clearInterval(liveTimer);
    for (const c of clients) c.socket.destroy();
    server.close(() => process.exit(0));
  });
}

server.listen(PORT, '127.0.0.1', () => console.log(`[mock] Gravity mock server on http://127.0.0.1:${server.address().port}`));
