import { applyIndexPrice, markIndexHistory } from './index-price.js';
// Data layer: REST helpers, the WebSocket feed, per-symbol live state and per-(symbol, tf) bar series.
import { Emitter, barTime, sessionStart, lowerBound, store, registerSymbolMeta, isDhanSymbol, isNseSymbol, symbolMeta, TFS, tradeInterval } from '../util.js';
import { projectResponse, projectFrame, canonicalQuantity } from './volume-display.js';
import { recordWatchReceipts } from './feed-status.js';
import { fpRows, sessionDelta } from './intervals/bars.js';
import { baseInterval, isInterval } from './intervals/parse.js';
import { MergedSeries } from './intervals/merged-series.js';
import { TradeSeries } from './intervals/trade-series.js';
import { isFormula } from './intervals/formula.js';
import { FormulaSeries, FormulaSymbol, formulaSymbols } from './intervals/formula-series.js';
export { fpRows };

// requests started by the inline script in index.html before any module loaded
const PF = (typeof window !== 'undefined' && window.__prefetch) || null;
function takePrefetch(key, match) { if (!PF || !PF[key] || PF['_used_' + key] || !match(PF)) return null; PF['_used_' + key] = true; return PF[key].then(value => projectResponse(({ big: 'bigtrades', heat: 'heatmap' })[key] || key, value)); }
export const timing = (typeof window !== 'undefined' && (window.__gt = window.__gt || {})) || {};

export const API = (path, params) => {
  if(path==='bigtrades'&&params?.min!=null)params={...params,min:canonicalQuantity(params.symbol,params.min)};
  const q = params ? '?' + new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== '')).toString() : '';
  return fetch('/api/' + path + q, { cache: 'no-store' }).then(r => { if (!r.ok) throw new Error(path + ' ' + r.status); return r.json(); }).then(value => projectResponse(path, value));
};

// ------------------------------------------------------------------ WebSocket feed
class Feed extends Emitter {
  constructor() {
    super();
    this.state = 'connecting';
    this.subs = new Map(); // root -> refcount
    this.backoff = 500;
    this.lastMsgAt = 0;
    this.connect();
  }
  connect() {
    const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
    this.setState('connecting');
    let ws;
    try { ws = new WebSocket(url); } catch { return this.retry(); }
    this.ws = ws;
    ws.onopen = () => {
      this.backoff = 500;
      this.setState('open');
      for (const root of this.subs.keys()) this.send({ op: 'subscribe', symbol: root, channels: ['trades', 'book', 'heat'], depth: isDhanSymbol(root) ? 200 : 100 });
      if (this.everOpen) this.emit('reconnect'); // only a real reconnect needs a resync
      this.everOpen = true;
      this.send({ op: 'subscribe', channels: ['watch'] });
      this.send({ op: 'focus', symbol: this.focus || null });
    };
    ws.onmessage = (ev) => {
      this.lastMsgAt = performance.now();
      let msg; try { msg = projectFrame(JSON.parse(ev.data)); } catch { return; }
      this.emit(msg.ch, msg);
    };
    ws.onclose = () => { this.setState('down'); this.retry(); };
    ws.onerror = () => { try { ws.close(); } catch { /* */ } };
  }
  retry() { clearTimeout(this._rt); this._rt = setTimeout(() => this.connect(), this.backoff); this.backoff = Math.min(10000, this.backoff * 1.7); }
  setState(s) { if (this.state !== s) { this.state = s; this.emit('state', s); } }
  send(o) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }
  subscribe(root) {
    const n = (this.subs.get(root) || 0) + 1;
    this.subs.set(root, n);
    if (n === 1) this.send({ op: 'subscribe', symbol: root, channels: ['trades', 'book', 'heat'], depth: isDhanSymbol(root) ? 200 : 100 });
  }
  unsubscribe(root) {
    const n = (this.subs.get(root) || 0) - 1;
    if (n <= 0) { this.subs.delete(root); this.send({ op: 'unsubscribe', symbol: root }); } else this.subs.set(root, n);
  }
}

// ------------------------------------------------------------------ Big trades (MotiveWave AggregateFilter rules, CONTRACT.md)
const f32 = Math.fround;
export class BigTradeFilter {
  constructor(emit, periodMs = 100) { this.emitFn = emit; this.period = periodMs; this.order = null; this.group = null; this.groupStart = 0; }
  static mk(tr) { const [ts, price, size, side, a] = tr; const agg = a == null || a === '' || a === 0 || a === '0' ? 0 : String(a); return { t: ts, price: f32(price), vol: f32(size), side, agg, pv: 0, merged: false, n: 1 }; }
  static merge(a, b) {
    const pv = (a.merged ? a.pv : f32(a.price * a.vol)) + f32(b.price * b.vol);
    const vol = f32(a.vol + b.vol);
    return { t: b.t, vol, pv, merged: true, price: f32(pv / vol), side: b.side, agg: b.agg, n: a.n + b.n };
  }
  push(tr) {
    const k = BigTradeFilter.mk(tr);
    if (k.agg === 0) { if (this.order) this.byPeriod(this.order); this.order = null; this.byPeriod(k); }
    else if (this.order && this.order.agg === k.agg) this.order = BigTradeFilter.merge(this.order, k);
    else { if (this.order) this.byPeriod(this.order); this.order = k; }
  }
  byPeriod(k) {
    const g = this.group;
    if (g && g.side === k.side && g.price === k.price && k.t - this.groupStart <= this.period) this.group = BigTradeFilter.merge(g, k);
    else { if (g) this.emitFn(g); this.group = k; this.groupStart = k.t; }
  }
  flush() { if (this.order) { this.byPeriod(this.order); this.order = null; } if (this.group) { this.emitFn(this.group); this.group = null; } }
}

// ------------------------------------------------------------------ per-symbol live state
class SymbolState extends Emitter {
  constructor(hub, meta) {
    super();
    this.hub = hub; this.meta = meta; this.root = meta.root;
    this.book = null;
    this.tape = []; // recent trades for Time & Sales (bounded)
    this.big = []; // [ts, price, size, side, fills, aggId] sorted by ts
    this.bigMin = meta.root === 'GC' ? 30 : 50;
    this.bigLoadedFrom = Infinity;
    this.dayVolLive = 0;
    this.lastPrice = meta.lastPrice; this.lastTs = meta.lastTs;
    this.filter = new BigTradeFilter(g => { if (g.vol >= this.bigMin) this.addBig([g.t, g.price, g.vol, g.side, g.n, g.agg], true); });
    this._ft = 0;
  }
  get tick() { return this.meta.tick; }
  onTrades(data) {
    for (const tr of data) { this.filter.push(tr); this.dayVolLive += tr[2]; }
    const last = data[data.length - 1];
    this.lastPrice = last[1]; this.lastTs = last[0];
    this.tape.push(...data);
    if (this.tape.length > 4000) this.tape.splice(0, this.tape.length - 3000);
    clearTimeout(this._ft);
    this._ft = setTimeout(() => this.filter.flush(), 150);
    this.emit('trades', data);
  }
  onPrice(m) {
    if (!Number.isFinite(m.t) || !Number.isFinite(m.price)) return;
    if (!this.lastTs || m.t >= this.lastTs) { this.lastPrice = m.price; this.lastTs = m.t; }
    this.emit('price', m);
  }
  addBig(row, live) {
    const a = this.big;
    if (!a.length || row[0] >= a[a.length - 1][0]) a.push(row);
    else a.splice(lowerBound(a, row[0], r => r[0]), 0, row);
    if (live) this.emit('bigtrade', row);
  }
  // Big trades at the active threshold (never min=1). The first call takes the inline prefetch (recent part of the
  // screen) and fetches the older part of the request in parallel; later calls page further back as you pan.
  loadBig(from) {
    if (from >= this.bigLoadedFrom) return;
    const gen = this.bigGen = this.bigGen || 0;
    const jobs = [];
    if (this.bigLoadedFrom === Infinity) {
      const pf = takePrefetch('big', p => p.root === this.root && p.bigMin === this.bigMin && (this.meta.root!=='NIFTY' || p.bigLotSize===this.meta.lotSize));
      if (pf) {
        jobs.push([pf, PF.bigFrom, null]);
        // the older part of the screen goes after the recent part (and behind the heatmap in the server's queue)
        const sym = this.root, min = this.bigMin, to = PF.bigFrom - 1;
        if (from < PF.bigFrom) jobs.push([pf.catch(() => null).then(() => new Promise(r => setTimeout(r, 150))).then(() => API('bigtrades', { symbol: sym, from, to, min })), from, to]);
        from = Math.min(from, PF.bigFrom);
      } else jobs.push([API('bigtrades', { symbol: this.root, from, min: this.bigMin }), from, null]);
    } else jobs.push([API('bigtrades', { symbol: this.root, from, to: this.bigLoadedFrom - 1, min: this.bigMin }), from, this.bigLoadedFrom - 1]);
    const prevFrom = this.bigLoadedFrom;
    this.bigLoadedFrom = from;
    for (const [p, jFrom, jTo] of jobs) {
      this.bigLoading = (this.bigLoading || 0) + 1; this.emit('loading');
      p.then(r => {
        if (gen !== this.bigGen) return;
        this.mergeBig(r.trades || [], jFrom, jTo);
        if (!timing.big) timing.big = Math.round(performance.now());
        this.emit('bigreset');
      }).catch(e => { console.warn('bigtrades', e); if (gen === this.bigGen && this.bigLoadedFrom === from) this.bigLoadedFrom = prevFrom; })
        .finally(() => { if (gen === this.bigGen) this.bigLoading--; this.emit('loading'); });
    }
  }
  // replace whatever we hold in [from, to] with rows (to = null: up to the last row; newer live rows are kept)
  mergeBig(rows, from, to) {
    const a = this.big;
    const end = to == null ? (rows.length ? rows[rows.length - 1][0] : from - 1) : to;
    const i = lowerBound(a, from, r => r[0]), k = lowerBound(a, end + 1, r => r[0]);
    this.big = a.slice(0, i).concat(rows, a.slice(k));
  }
  // Full tape (every print) only for studies that need it (Large Prints). Live prints stay in this.tape.
  // It goes back 12 hours at most, or to `open` for a study that adds up from the session open.
  ensureTape(from, open = null) {
    const now = Date.now();
    from = Math.max(from, now - 12 * 3600000);
    if (open != null) from = Math.min(from, Math.max(open, now - 24 * 3600000));
    if (this.tapeLoading || (this.tapeFrom != null && from >= this.tapeFrom) || Date.now() < (this.tapeRetryAt || 0)) return;
    const to = this.tapeFrom != null ? this.tapeFrom - 1 : null, LIMIT = 50000;
    this.tapeLoading = true; this.emit('loading');
    // pages walk backwards from the newest print (without `from` the server returns the last `limit` up to `to`)
    API('trades', { symbol: this.root, to, limit: LIMIT }).then(r => {
      let rows = r.trades || [];
      const full = rows.length >= LIMIT;
      if (full) { // the page may cut through prints of one millisecond: leave that one whole for the next page
        const k = rows.findIndex(t => t[0] > rows[0][0]);
        if (k > 0) rows = rows.slice(k);
      }
      if (to == null) { this.tapeHist = rows; this.tapeHistEnd = rows.length ? rows[rows.length - 1][0] : 0; }
      else this.tapeHist = rows.concat(this.tapeHist || []);
      this.tapeFrom = full ? rows[0][0] : 0;
      this.tapeLoading = false;
      this.emit('tapeload');
    }).catch(e => { console.warn('trades', e); this.tapeLoading = false; this.tapeRetryAt = Date.now() + 15000; })
      .finally(() => this.emit('loading'));
  }
  fullTape() {
    if (!this.tapeHist) return this.tape;
    const end = this.tapeHistEnd, live = this.tape;
    let i = live.length; while (i > 0 && live[i - 1][0] > end) i--;
    return i >= live.length ? this.tapeHist : this.tapeHist.concat(live.slice(i));
  }
  setBigMin(min) {
    if (min === this.bigMin) return;
    const from = this.bigLoadedFrom;
    this.bigMin = min; this.big = []; this.bigLoadedFrom = Infinity; this.bigGen = (this.bigGen || 0) + 1; this.bigLoading = 0;
    if (from !== Infinity) this.loadBig(from);
    this.emit('bigreset');
  }
}

// ------------------------------------------------------------------ bar series
// Background history for session studies (VWAP, previous session, daily pivots) stops at this many bars.
const SESSION_BARS_MAX = 6000;
export class Series extends Emitter {
  constructor(hub, root, tf) {
    super();
    this.hub = hub; this.root = root; this.tf = tf; this.tfms = tf * 1000;
    this.bars = [];
    this.hasMore = true; this.loadingMore = false; this.ready = false; this.error = null;
    this.refs = 0;
    this.sym = hub.sym(root);
    this._unsub = [];
    this.buffer = []; this.priceBuffer = [];
    this._unsub.push(this.sym.on('trades', d => this.onTrades(d)));
    this._unsub.push(this.sym.on('price', m => this.onPrice(m)));
    this._unsub.push(hub.feed.on('provider_reconnect', m => { if (m.provider === 'Dhan' && isDhanSymbol(this.root) && this.ready) this.resync(); }));
    this._unsub.push(hub.feed.on('reconnect', () => { if (this.ready) this.resync(); }));
    this.load();
  }
  // first page fits the screen; older history is fetched in the background right after the first draw
  limitFor() { return Math.min(1500, Math.max(400, this.hub.barsHint || 0)); }
  async load() {
    clearTimeout(this.retryTimer);
    const gen = this.gen = (this.gen || 0) + 1;
    this.loadingMore = false;
    this.ready = false; this.buffer = [];
    this.loading = 'bars'; this.emit('loading');
    try {
      const pf = takePrefetch('bars', p => p.root === this.root && p.tf === this.tf);
      const r = await (pf || API('bars', { symbol: this.root, tf: this.tf, limit: this.limitFor(), fp: 1 }));
      if (gen !== this.gen) return;
      this.bars = r.bars || [];
      if (this.root === 'NIFTY_SPOT' || this.sym.meta.kind === 'INDEX') markIndexHistory(this.bars,this.tf,this.root);
      // draw immediately; the forming bar is rebuilt from raw trades right after (live trades stay buffered until then)
      this.computeCVD(0);
      this.ready = true; this.error = null;
      this.holdMoreUntil = Date.now() + 1400; // let the first-load layers go first
      this.loading = 'tape'; this.emit('loading');
      if (!timing.bars) timing.bars = Math.round(performance.now());
      this.emit('reset');
      const formingAt = this.bars[this.bars.length - 1]?.t;
      await this.rebuildLast(() => gen === this.gen);
      if (gen !== this.gen) return;
      this.computeCVD(Math.max(0, this.bars.length - 2));
      this.loading = null; this.emit('loading');
      this.emit('update', false, formingAt); // the last argument is the time of the first bar that changed
      // backfill older history without blocking anything
      setTimeout(() => this.loadSessions(gen, this.bars.length < 1200), 1500); // after the other first-load layers
      if (this.resyncAgain) this.resync();
    } catch (e) {
      if (gen !== this.gen) return;
      this.loading = null; this.error = String(e.message || e); this.emit('error', this.error); this.emit('loading');
      this.retryTimer = setTimeout(() => { if (gen === this.gen) this.load(); }, 3000);
    }
  }
  // rebuild the forming bar from raw trades so live trades can be de-duplicated against it
  async rebuildLast(current) {
    const last = this.bars[this.bars.length - 1];
    if (this.sym.meta.kind === 'INDEX' || this.root === 'NIFTY_SPOT') {
      this.buffer = null;
      for (const m of this.priceBuffer.splice(0)) applyIndexPrice(this.bars, m, this.tf, this.root);
      return;
    }
    if (!last) { const buf = this.buffer; this.buffer = null; for (const t of buf) this.applyTrade(t); return; }
    let trades = null, failed = false;
    try {
      const pf = takePrefetch('trades', p => p.root === this.root && p.tf === this.tf && p.tradesFrom === last.t);
      const r = await (pf || API('trades', { symbol: this.root, from: last.t, limit: 5000 }));
      if (r.trades && r.trades.length < 5000) trades = r.trades;
    } catch { failed = true; } // keep REST bar
    if (!current()) return;
    const buf = this.buffer; this.buffer = null;
    if (trades?.length || (trades && !isDhanSymbol(this.root))) {
      const seen = new Set();
      const key = t => t[0] + '|' + t[1] + '|' + t[2] + '|' + t[4] + '|' + t[5];
      // A broker bar can precede the first recorded trade by several intervals.
      if (trades.length && barTime(trades[0][0], this.tf, this.root) === last.t) this.bars.pop();
      for (const t of trades) { seen.add(key(t)); this.applyTrade(t); }
      for (const t of buf) if (!seen.has(key(t))) this.applyTrade(t);
    } else {
      last.fpm = new Map((last.fp || []).map(r => [r[0], [r[1], r[2]]]));
      last.fpDirty = true;
      for (const t of buf) if (t[0] >= last.t + this.tfms) this.applyTrade(t);
    }
    return !failed;
  }
  // One at a time: two running together (chart and provider reconnect) would share and clear one trade buffer.
  resync() {
    if (this.closed) return;
    if (this.resyncing || this.loading) { this.resyncAgain = true; return this.resyncing; }
    clearTimeout(this.retryTimer);
    this.resyncAgain = false;
    const gen = this.gen, root = this.root, symbol = this.sym.meta.symbol;
    const current = () => gen === this.gen && root === this.root && symbol === this.sym.meta.symbol;
    this.resyncing = this.resyncOnce(current).then(ok => {
      this.resyncing = null;
      if (!current()) {
        if (gen === this.gen) this.buffer = null;
        return;
      }
      if (ok) {
        this.retryDelay = 0;
        if (this.resyncAgain) return this.resync();
      } else {
        this.retryDelay = Math.min(30000, (this.retryDelay || 500) * 2);
        this.retryTimer = setTimeout(() => {
          if (current()) this.resync();
        }, this.retryDelay);
      }
    });
    return this.resyncing;
  }
  async resyncOnce(current) {
    // After a reconnect refetch the tail, or the first page for an empty series.
    const n = this.bars.length;
    try {
      const from = this.bars[Math.max(0, n - 3)]?.t;
      this.buffer = [];
      const r = await API('bars', { symbol: this.root, tf: this.tf, from, limit: n ? undefined : this.limitFor(), fp: 1 });
      if (!current()) return;
      const i = lowerBound(this.bars, from, b => b.t);
      const fresh = r.bars || [];
      if (this.root === 'NIFTY_SPOT' || this.sym.meta.kind === 'INDEX') markIndexHistory(fresh,this.tf,this.root);
      this.bars.splice(i, this.bars.length - i, ...fresh);
      const rebuilt = await this.rebuildLast(current);
      if (!current()) return;
      this.computeCVD(Math.max(0, i - 1));
      this.emit('update', true, from);
      return rebuilt !== false;
    } catch {
      if (!current()) return;
      const buf = this.buffer; this.buffer = null;
      if (buf && buf.length) this.applyLive(buf); // keep the bars we have, plus what arrived meanwhile
      if (this.root === 'NIFTY_SPOT' || this.sym.meta.kind === 'INDEX') { for (const m of this.priceBuffer.splice(0)) applyIndexPrice(this.bars,m,this.tf,this.root); this.emit('update',true); }
    }
  }
  // older history, one page at a time; the chart asks again while the left edge is within a screen or so
  async loadMore(want = 0) {
    if (!this.hasMore && Date.now() > (this.retryAt || 0)) this.hasMore = true; // the server keeps importing older days
    if (!this.hasMore || this.loadingMore || !this.bars.length || Date.now() < (this.holdMoreUntil || 0)) return;
    this.loadingMore = true; this.emit('loading');
    const gen = this.gen, first = this.bars[0].t;
    try {
      const limit = Math.min(5000, Math.max(1000, Math.ceil(want * 2)));
      const r = await API('bars', { symbol: this.root, tf: this.tf, to: first - 1, limit, fp: 1 });
      if (gen !== this.gen || !this.bars.length || this.bars[0].t !== first) return; // reloaded meanwhile: drop the page
      const add = (r.bars || []).filter(b => b.t < first);
      if (!add.length) { this.hasMore = false; this.retryAt = Date.now() + 60000; }
      else {
        this.bars = add.concat(this.bars); this.computeCVD(0); this.emit('prepend', add.length);
      }
    } catch (e) { console.warn('loadMore', e); this.holdMoreUntil = Date.now() + 3000; }
    finally { if (gen === this.gen) { this.loadingMore = false; this.emit('loading'); } }
  }
  // True while the current or previous session starts before the first loaded bar and can be reached within
  // SESSION_BARS_MAX. An earlier session's bar proves that a session is loaded from its beginning.
  needsSession() {
    const bars = this.bars, n = bars.length;
    if (!n || this.tf >= 86400 || n >= SESSION_BARS_MAX) return false;
    const start = sessionStart(bars[n - 1].t, this.root), current = (bars[n - 1].t - start) / this.tfms + 1;
    if (current > SESSION_BARS_MAX) return false;
    const i = lowerBound(bars, start, b => b.t), day = (isNseSymbol(this.root) ? 6.5 : 23) * 3600000;
    const both = current + day / this.tfms <= SESSION_BARS_MAX;
    if (!i) return both || bars[0].t > start;
    if (!both) return false;
    const prev = sessionStart(bars[i - 1].t, this.root);
    return bars[0].t > prev && sessionStart(bars[0].t, this.root) === prev;
  }
  // one page at a time, with a pause between pages so that live data and other charts go first
  async loadSessions(gen, page = false) {
    if (gen !== this.gen || this.refs <= 0 || !(page || this.needsSession())) return;
    const first = this.bars[0]?.t;
    await this.loadMore();
    if (gen === this.gen && this.hasMore && this.needsSession()) setTimeout(() => this.loadSessions(gen), this.bars[0].t < first ? 250 : 3000);
  }
  onPrice(m) {
    if (this.buffer || !this.ready) { this.priceBuffer.push(m); if (this.priceBuffer.length > 5000) this.priceBuffer.shift(); return; }
    const appended = applyIndexPrice(this.bars, m, this.tf, this.root);
    this.emit('update', appended > 0, barTime(m.t, this.tf, this.root));
  }
  onTrades(data) {
    if (this.buffer) { this.buffer.push(...data); return; }
    if (!this.ready) return;
    this.applyLive(data);
  }
  applyLive(data) {
    let appended = 0, first = Infinity;
    for (const t of data) { appended += this.applyTrade(t); if (t[0] < first) first = t[0]; }
    // a late print changes the delta of its own bar and so of every bar after it
    const since = barTime(first, this.tf, this.root), late = lowerBound(this.bars, since, b => b.t);
    this.computeCVD(Math.max(0, Math.min(this.bars.length - 1 - appended, late)));
    this.emit('update', appended > 0, since);
  }
  applyTrade(tr) {
    const [ts, price, size, side] = tr;
    const t = barTime(ts, this.tf, this.root);
    const tick = this.sym.tick;
    let b = this.bars[this.bars.length - 1];
    let added = 0;
    if (!b || t > b.t) {
      b = { t, o: price, h: price, l: price, c: price, v: 0, bv: 0, sv: 0, n: 0, fp: [], fpm: new Map(), fpDirty: false, ...(isDhanSymbol(this.root) ? { flowCoverage: 'estimated' } : {}) };
      this.bars.push(b); added = 1;
    } else if (t < b.t) {
      const i = lowerBound(this.bars, t, x => x.t);
      b = this.bars[i];
      if (!b || b.t !== t) return 0;
      if (!b.fpm) b.fpm = new Map((b.fp || []).map(r => [r[0], [r[1], r[2]]]));
    } else if (!b.fpm) b.fpm = new Map((b.fp || []).map(r => [r[0], [r[1], r[2]]]));
    if (price > b.h) b.h = price; if (price < b.l) b.l = price;
    if (t === this.bars[this.bars.length - 1].t) b.c = price;
    b.v += size; b.n++;
    if (side > 0) b.bv += size; else b.sv += size;
    const pt = Math.round(price / tick);
    let e = b.fpm.get(pt); if (!e) b.fpm.set(pt, e = [0, 0]);
    e[side > 0 ? 1 : 0] += size;
    b.fpDirty = true;
    return added;
  }
  // Session cumulative delta: blank until the session open is loaded (see sessionDelta). Daily bars hold whole
  // sessions and keep one running total from the first loaded day.
  computeCVD(from) {
    const bars = this.bars, daily = this.tf >= 86400, first = bars[0];
    sessionDelta(bars, from, daily ? () => 0 : t => sessionStart(t, this.root), daily || !first || first.t <= sessionStart(first.t, this.root));
  }
  release() {
    if (--this.refs > 0 || this.closed) return;
    this.closed = true;
    this.gen++;
    clearTimeout(this.retryTimer);
    for (const u of this._unsub) u();
    this.hub.dropSeries(this);
  }
}

// ------------------------------------------------------------------ hub
class Hub extends Emitter {
  constructor() {
    super();
    this.feed = new Feed();
    this.symbols = new Map(); // root -> meta
    this.states = new Map();
    this.series = new Map();
    this.latency = null;
    this.status = null;
    this.statusReceivedAt = null;
    this.watchlist = new Map(); this.pins = [];
    this.watchReceivedAt = new Map();
    this.feed.on('state', state => { if (state !== 'open') this.statusReceivedAt = null; });
    this.feed.on('watch', m => {
      recordWatchReceipts(this.watchReceivedAt, m, performance.now());
      if (m.full) this.watchlist.clear();
      for (const id of m.removed || []) this.watchlist.delete(id);
      for (const row of m.rows || []) this.watchlist.set(row.id, row);
      if (m.pins) this.pins = m.pins;
      this.emit('watch', m);
    });
    this.feed.on('hello', m => this.setSymbols(m.symbols));
    this.feed.on('trades', m => { const s = this.byContract(m.symbol); if (s && m.data && m.data.length) s.onTrades(m.data); });
    this.feed.on('price', m => { const s = this.byContract(m.symbol); if (s) s.onPrice(m); });
    this.feed.on('book', m => { const s = this.byContract(m.symbol); if (s) { s.book = m; s.emit('book', m); } });
    this.feed.on('heat', m => { const s = this.byContract(m.symbol); if (s) s.emit('heat', m); });
    this.feed.on('status', m => { this.status = m; this.statusReceivedAt = performance.now(); this.emit('status', m); });
    const cached = store.get('symbols', null);
    if (Array.isArray(cached) && cached.length) this.setSymbols(cached);
    const fresh = (takePrefetch('symbols', () => true) || API('symbols')).then(list => { this.setSymbols(list); store.set('symbols', list); }).catch(e => { console.warn('symbols', e); });
    this.ready = cached && cached.length ? Promise.resolve() : fresh;
    setTimeout(() => this.pingLoop(), 3000); // keep the first seconds for data requests
  }
  async pingLoop() {
    const t0 = performance.now();
    try { const r = await fetch('/api/symbols', { cache: 'no-store' }); const list = await r.json(); this.setSymbols(list); this.latency = Math.round(performance.now() - t0); this.emit('latency', this.latency); }
    catch { this.latency = null; this.emit('latency', null); }
    setTimeout(() => this.pingLoop(), 5000);
  }
  setSymbols(list) {
    list = projectResponse('symbols', list);
    if (!Array.isArray(list)) return;
    this.symbols = new Map();
    for (const m of list) {
      registerSymbolMeta(m); this.symbols.set(m.root, m);
      const st = this.states.get(m.root);
      if (st) { st.meta = m; if (Number.isFinite(m.lastPrice) && (st.lastPrice == null || (Number.isFinite(m.lastTs) && m.lastTs > (st.lastTs || 0)))) { st.lastPrice = m.lastPrice; st.lastTs = m.lastTs; } }
    }
    for (const st of this.states.values()) st.followSession?.();
    this.emit('symbols');
  }
  byContract(c) {
    for (const st of this.states.values()) if (st.meta.symbol === c || st.root === c) return st;
    return null;
  }
  meta(root) { return this.symbols.get(root); }
  sym(root) {
    let s = this.states.get(root);
    if (!s && isFormula(root)) this.states.set(root, s = new FormulaSymbol(this, root));
    if (!s) {
      const meta = this.symbols.get(root) || { ...symbolMeta(root), root, symbol: root, tick: symbolMeta(root)?.tick || (root === 'GC' ? .1 : .25), decimals: root === 'GC' ? 1 : 2, name: root, exchange: symbolMeta(root)?.exchange || 'CME' };
      s = new SymbolState(this, meta);
      this.states.set(root, s);
    }
    return s;
  }
  /** Server symbols behind a chart root: the root itself, or each symbol of a formula. */
  feedSymbols(root) { return isFormula(root) ? formulaSymbols(root) : [root]; }
  focus(root) { root = root ? this.feedSymbols(root)[0] : root; this.feed.focus = root; this.feed.send({ op: 'focus', symbol: root || null }); }
  pin(symbols) { this.pins = symbols; this.feed.send({ op: 'pin', symbols }); this.emit('watch', {}); }
  subscribe(root) { this.sym(root); for (const s of this.feedSymbols(root)) { this.sym(s); this.feed.subscribe(s); } }
  unsubscribe(root) { for (const s of this.feedSymbols(root)) this.feed.unsubscribe(s); }
  getSeries(root, tf) {
    const k = root + '|' + tf;
    let s = this.series.get(k);
    if (!s) this.series.set(k, s = this.openSeries(root, tf));
    s.refs++;
    return s;
  }
  openSeries(root, tf) {
    if (isFormula(root)) return new FormulaSeries(this, root, tf);
    if (tradeInterval(tf)) return new TradeSeries(this, root, tf, API);
    const base = !TFS.includes(tf) && isInterval(tf) ? baseInterval(tf, root) : tf;
    return base === tf ? new Series(this, root, tf) : new MergedSeries(this, root, tf, base);
  }
  dropSeries(s) { this.series.delete(s.root + '|' + s.tf); }
}

export const hub = new Hub();
