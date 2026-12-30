// /api/opt: option chain, exposure, volatility and flow. Read-only. Outside requests are OFF unless fetchEnabled is true.
//   GET /api/opt/view?symbol=NQ&chain=NDX&expiry=all|nearest|week|month|<id>&method=oi|flow
//   GET /api/opt/chain?symbol=NQ&chain=NDX&expiry=<id>      quotes of one expiry
//   GET /api/opt/history?symbol=NQ&chain=NDX                recorded exposure columns and one row per day
import fs from 'node:fs';
import path from 'node:path';
import { analyse, applyPrints, expiryId, prepare, volumeChanges } from './analysis.js';
import { between } from './maths.js';
import { dhanSource, STAND_INS } from './sources.js';

const COLUMN_MS = 5 * 60000, MAX_COLUMNS = 400, MAX_DAYS = 400, MAX_ACTIVITY = 20000, MAX_CHAINS = 24, RETRY_MS = 60000;
const dateIn = (tz, ts) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(ts);
const median = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** IV rank: where today's 30-day volatility sits between the lowest and highest recorded day. */
export function volatilityContext(days) {
  const iv = days.filter(d => d.iv30 != null).map(d => d.iv30), last = days.at(-1)?.iv30 ?? null, lo = Math.min(...iv), hi = Math.max(...iv);
  const closes = days.filter(d => d.spot > 0).slice(-21).map(d => d.spot);
  let realized = null;
  if (closes.length === 21) { const r = closes.slice(1).map((c, i) => Math.log(c / closes[i])), mean = r.reduce((a, b) => a + b, 0) / 20; realized = Math.sqrt(r.reduce((a, b) => a + (b - mean) ** 2, 0) / 19 * 252); }
  const enough = iv.length >= 20 && last != null;
  return { days: iv.length, needed: 20, iv30: last, rank: enough && hi > lo ? (last - lo) / (hi - lo) * 100 : null, percentile: enough ? iv.filter(v => v < last).length / (iv.length - 1) * 100 : null, low: enough ? lo : null, high: enough ? hi : null,
    realized20: realized, premium: realized != null && last != null ? (last - realized) * 100 : null };
}

export class OptionsService {
  /**
   * sources: {root: {chainName: source}}; the defaults are the NQ and GC stand-ins.
   * dhanChain(root): the server's existing chain reader, for Indian symbols. isDhan(root): whether to use it.
   * priceAt(root, ts): chart price at a time, for moving strikes to the chart. tickOf(root). rootOf(symbol).
   */
  constructor({ dataDir, fetchEnabled = false, sources = STAND_INS, dhanChain = null, isDhan = () => false, priceAt = async () => null, tickOf = () => 0.01, rootOf = s => s, now = Date.now, fetchImpl, log = () => {} }) {
    Object.assign(this, { dataDir, fetchEnabled, sources, dhanChain, isDhan, priceAt, tickOf, rootOf, now, fetchImpl, log });
    this.chains = new Map();
  }
  source(root, chain) {
    const own = Object.hasOwn(this.sources, root) ? this.sources[root] : null;
    if (own) { const names = Object.keys(own), name = chain && Object.hasOwn(own, chain) ? chain : names[0]; return { name, names, source: own[name] }; }
    if (this.dhanChain && this.isDhan(root)) return { name: 'NSE', names: ['NSE'], source: dhanSource(root, this.dhanChain) };
    return null;
  }
  file(root, name) { return path.join(this.dataDir, 'options', `${root}-${name}`.replace(/[^A-Za-z0-9-]/g, '_') + '.json'); }
  state(root, name, source) {
    const key = `${root}|${name}`; let s = this.chains.get(key);
    if (s) { this.chains.delete(key); this.chains.set(key, s); return s; }                         // most recently used last
    s = { root, name, source, chain: null, fetchedAt: null, triedAt: -Infinity, error: null, volumes: null, date: null, activity: [], flow: new Map(), flowSince: null, ratios: [], ratio: null, columns: [], days: [] };
    if (this.dataDir) try {
      const d = JSON.parse(fs.readFileSync(this.file(root, name), 'utf8'));
      if (d.v === 1) Object.assign(s, { columns: d.columns || [], days: d.days || [], flow: new Map(d.flow || []), flowSince: d.flowSince ?? null });
    } catch (e) { if (e.code !== 'ENOENT') this.log('options history could not be read', e.message); }
    this.chains.set(key, s);
    for (const [k, old] of this.chains) { if (this.chains.size <= MAX_CHAINS) break; if (old !== s && !old.pending) this.chains.delete(k); }
    return s;
  }
  /** Asks the source again when the last answer is old. Only runs when someone looks, and only when fetching is on. */
  refresh(s) {
    const wait = s.error ? RETRY_MS : s.source.ttl;
    if (!this.fetchEnabled || s.pending || this.now() - s.triedAt < wait) return s.pending;
    s.triedAt = this.now();
    s.pending = s.source.load({ fetchImpl: this.fetchImpl }).then(chain => this.ingest(s, chain)).catch(e => { s.error = e.shown ? e.message : 'The option chain could not be loaded.'; this.log('options', s.root, e.message); }).finally(() => { s.pending = null; });
    return s.pending;
  }
  /** Takes one parsed chain. Demos and tests call this directly with made-up data. */
  async ingest(s, chain) {
    if (!chain || !(chain.spot > 0) || !chain.contracts?.length) throw new Error('unusable chain');
    if (s.chain && chain.asOf < s.chain.asOf) return;
    const date = dateIn(s.source.tz || 'America/New_York', chain.asOf);
    if (s.date !== date) { s.volumes = null; s.activity = []; s.date = date; }
    const known = new Map(chain.contracts.map(c => [c.key, c]));
    const fresh = s.source.tradeSide ? (chain.prints || []).filter(p => known.has(p.key) && p.qty > 0 && p.px > 0).map(p => { const c = known.get(p.key); return { ...p, side: p.side === 1 || p.side === -1 ? p.side : 0, expiry: expiryId(c), right: c.right, strike: c.strike, premium: p.qty * p.px * chain.multiplier }; }) : volumeChanges(s.volumes, chain);
    s.activity.push(...fresh); if (s.activity.length > MAX_ACTIVITY) s.activity.splice(0, s.activity.length - MAX_ACTIVITY);
    if (s.source.tradeSide) { applyPrints(s.flow, fresh); if (fresh.length) s.flowSince ??= fresh[0].t; for (const k of s.flow.keys()) if (!known.has(k)) s.flow.delete(k); }
    s.volumes = new Map(chain.contracts.map(c => [c.key, c.vol]));
    // The chain can be 15 minutes old, so compare it with the chart price of that same moment.
    const price = await Promise.resolve(this.priceAt(s.root, chain.asOf)).catch(() => null);
    if (price > 0) { s.ratios.push(price / chain.spot); s.ratios = s.ratios.slice(-5); s.ratio = median(s.ratios); }
    s.chain = chain; s.fetchedAt = this.now(); s.error = null;
    this.record(s);
  }
  analysis(s, { expiry = 'all', method = 'oi' } = {}) {
    const key = `${s.fetchedAt}|${expiry}|${method}|${Math.floor(this.now() / 60000)}`; s.memo = s.memo?.fetchedAt === s.fetchedAt ? s.memo : { fetchedAt: s.fetchedAt, map: new Map() };
    if (!s.memo.map.has(key)) { if (s.memo.map.size > 24) s.memo.map.clear(); s.memo.map.set(key, analyse({ chain: s.chain, source: s.source, now: this.now(), ratio: s.ratio, tick: this.tickOf(s.root), expiry, method, flow: s.flow, flowSince: s.flowSince, activity: s.activity })); }
    return s.memo.map.get(key);
  }
  record(s) {
    const a = this.analysis(s, { method: 'flow' }), t = Math.floor(s.chain.asOf / COLUMN_MS) * COLUMN_MS, sig = v => (v == null ? null : +v.toPrecision(5));
    const near = a.rows.filter(r => Math.abs(r.raw / a.spot - 1) <= 0.08).sort((x, y) => (y.absGex ?? 0) - (x.absGex ?? 0)).slice(0, 60).sort((x, y) => x.strike - y.strike);
    const put = (list, row, key, max) => { if (list.at(-1)?.[key] === row[key]) list[list.length - 1] = row; else list.push(row); if (list.length > max) list.splice(0, list.length - max); };
    if (s.ratio) put(s.columns, { t, method: a.method.used, spot: sig(a.chartSpot), flip: sig(a.levels.flip), gex: sig(a.totals.gex), dex: sig(a.totals.dex), vex: sig(a.totals.vex), charm: sig(a.totals.charm), rows: near.map(r => [r.strike, sig(r.gex), sig(r.dex), sig(r.vex), sig(r.charm)]) }, 't', MAX_COLUMNS);
    const skew30 = between(a.expiries.filter(e => e.skew != null).map(e => [e.days, e.skew]), 30);
    put(s.days, { date: s.date, t: s.chain.asOf, spot: a.spot, iv30: a.volatility.iv30, skew: skew30, gex: sig(a.totals.gex), method: a.method.used, callVol: a.totals.callVol, putVol: a.totals.putVol }, 'date', MAX_DAYS);
    if (!this.dataDir) return;
    try {
      const file = this.file(s.root, s.name); fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify({ v: 1, columns: s.columns, days: s.days, flow: [...s.flow], flowSince: s.flowSince })); fs.renameSync(file + '.tmp', file);
    } catch (e) { this.log('options history could not be saved', e.message); }
  }

  /** Every answer starts with what the numbers are, where they come from and how old they are. */
  head(root, picked, s) {
    const src = picked.source, age = s.chain ? Math.max(0, this.now() - s.chain.asOf) : null;
    const status = s.chain ? 'ready' : !this.fetchEnabled ? 'off' : s.error ? 'unavailable' : 'loading';
    const message = { ready: s.error ? `${s.error} Showing the last chain.` : null, off: 'Loading option chains is switched off on this server.', unavailable: s.error, loading: 'Loading the option chain.' }[status];
    return { status, message, symbol: root, chain: picked.name, chains: picked.names, source: { name: src.name, underlying: src.underlying, delay: src.delay, standIn: src.standIn || null, currency: src.currency || '$', tradeSide: !!src.tradeSide }, asOf: s.chain?.asOf ?? null, ageMs: age, stale: age != null && age > 60 * 60000, fetchedAt: s.fetchedAt, now: this.now(),
      model: 'European options, no interest or dividends. US fund options can be exercised early, so their values are approximate.' };
  }
  async answer(kind, q) {
    const root = String(this.rootOf(String(q.get('symbol') || '').toUpperCase().slice(0, 40)) || ''), picked = this.source(root, q.get('chain'));
    if (!picked) return { status: 'unsupported', message: `No option chain is set up for ${root || 'this symbol'}.`, symbol: root };
    const s = this.state(root, picked.name, picked.source), wait = this.refresh(s);
    if (wait && !s.chain) await wait;
    const head = this.head(root, picked, s);
    if (kind === 'history') return { ...head, status: s.columns.length || s.days.length ? 'ready' : head.status, columns: s.columns, days: s.days, context: volatilityContext(s.days) };
    if (!s.chain) return head;
    const expiry = String(q.get('expiry') || 'all').slice(0, 12), a = this.analysis(s, { expiry, method: q.get('method') === 'flow' ? 'flow' : 'oi' });
    if (kind === 'view') return { ...head, ...a, context: volatilityContext(s.days) };
    const id = a.chosen[0], now = this.now(), rows = new Map();
    for (const c of prepare({ ...s.chain, contracts: s.chain.contracts.filter(c => expiryId(c) === id) }, now)) {
      const r = rows.get(c.strike) || rows.set(c.strike, { strike: c.strike, chartStrike: s.ratio ? c.strike * s.ratio : null, call: null, put: null }).get(c.strike);
      r[c.right === 'C' ? 'call' : 'put'] = { bid: c.bid, ask: c.ask, last: c.last, lastMs: c.lastMs, vol: c.vol, oi: c.oi, iv: c.sigma, ivFrom: c.ivFrom, delta: c.g?.delta ?? null, gamma: c.g?.gamma ?? null };
    }
    return { ...head, spot: a.spot, chartSpot: a.chartSpot, expiry: id ?? null, expiries: a.expiries, move: a.expiries.find(e => e.id === id)?.move ?? null, rows: [...rows.values()].sort((x, y) => x.strike - y.strike) };
  }
}

/** Returns handle(req, res, url) -> true when the path was one of ours. */
export function createOptionsApi(options) {
  const service = options instanceof OptionsService ? options : new OptionsService(options);
  const handle = async (req, res, url) => {
    const kind = /^\/api\/opt\/(view|chain|history)$/.exec(url.pathname)?.[1];
    if (!kind) return false;
    let code = 200, body;
    if (req.method !== 'GET' && req.method !== 'HEAD') { code = 405; body = { error: 'method not allowed' }; }
    else try { body = await service.answer(kind, url.searchParams); } catch (e) { service.log('options answer failed', e.message); code = 500; body = { error: 'options failed' }; }
    const buf = Buffer.from(JSON.stringify(body));
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': buf.length }); res.end(req.method === 'HEAD' ? undefined : buf);
    return true;
  };
  handle.service = service;
  return handle;
}
