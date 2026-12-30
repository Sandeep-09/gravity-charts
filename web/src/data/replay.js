// Bar replay, the part without a screen: the timeline, what is known at a moment, and a practice account.
//
// One rule holds everywhere: `cutoff` is the replay clock, and only what happened strictly before it is known.
// Data is fetched ahead of the clock for smooth playback, but it stays inside this file until the clock passes it.
import { Emitter, clamp, lowerBound, nextBarTime, tzOffset } from '../util.js';

const MINUTE = 60000, HOUR = 60 * MINUTE;

// ------------------------------------------------------------------ timeline
/** When bar i is complete: its nominal end, or earlier if the next bar starts sooner. */
export function barEnd(bars, i, tf, root) {
  const end = nextBarTime(bars[i].t, tf, root), next = bars[i + 1];
  return next && next.t < end ? next.t : end;
}
/** Bars that may be replayed: every bar already complete at `now`. */
export function replayable(bars, tf, root, now = Date.now()) {
  let n = bars.length;
  while (n > 0 && barEnd(bars, n - 1, tf, root) > now) n--;
  return n;
}
/** Index of the newest bar that has started before the cutoff, -1 when none has. */
export const barAt = (bars, cutoff) => lowerBound(bars, cutoff, b => b.t) - 1;

/** The clock one step on (or back). `res` is the step in seconds; a step never crosses a bar's end. */
export function stepCutoff(bars, cutoff, dir, { tf, res = tf, root = '', now = Date.now() }) {
  const n = replayable(bars, tf, root, now), ms = res * 1000;
  if (!n) return cutoff;
  const first = Math.min(bars[0].t + ms, barEnd(bars, 0, tf, root)), last = barEnd(bars, n - 1, tf, root);
  const i = Math.min(barAt(bars, cutoff), n - 1);
  if (i < 0) return first;
  if (dir > 0) {
    const end = barEnd(bars, i, tf, root);
    if (cutoff < end) return Math.min(end, cutoff + ms);
    return i + 1 < n ? Math.min(barEnd(bars, i + 1, tf, root), bars[i + 1].t + ms) : last;
  }
  const end = barEnd(bars, i, tf, root), from = Math.min(cutoff, end);
  // back to the previous multiple of the step inside this bar, else to the end of the bar before
  const k = Math.ceil((from - bars[i].t) / ms) - 1;
  if (k > 0) return bars[i].t + k * ms;
  return i > 0 ? barEnd(bars, i - 1, tf, root) : first;
}

/** "2026-10-05T09:30" read as wall-clock time in `tz`, as epoch ms (NaN when it is not a date). */
export function zonedTime(text, tz) {
  const wall = Date.parse(String(text) + (/T\d\d:\d\d$/.test(text) ? ':00Z' : 'Z'));
  if (!Number.isFinite(wall)) return NaN;
  let utc = wall;
  for (let i = 0; i < 3; i++) utc = wall - tzOffset(tz, utc);
  return utc;
}
export function zonedInput(ts, tz) { return new Date(ts + tzOffset(tz, ts)).toISOString().slice(0, 16); }

/** Join finer bars into the unfinished bar. Only finer bars that are complete at the cutoff count. */
export function formingBar(bar, parts, cutoff, res) {
  const rows = parts.filter(p => p.t >= bar.t && p.t + res * 1000 <= cutoff && p.n !== 0);
  if (!rows.length) return null;
  const out = { t: bar.t, o: rows[0].o, h: -Infinity, l: Infinity, c: rows.at(-1).c, v: 0, bv: 0, sv: 0, n: 0, fp: [] };
  if (bar.flowCoverage) out.flowCoverage = bar.flowCoverage;
  const prices = new Map();
  for (const p of rows) {
    if (p.h > out.h) out.h = p.h;
    if (p.l < out.l) out.l = p.l;
    for (const k of ['v', 'bv', 'sv', 'n']) out[k] += p[k] || 0;
    for (const [pt, sell, buy] of p.fp || []) { const e = prices.get(pt) || [0, 0]; e[0] += sell; e[1] += buy; prices.set(pt, e); }
  }
  out.fp = [...prices].sort((a, b) => a[0] - b[0]).map(([pt, e]) => [pt, e[0], e[1]]);
  // cumulative delta before this bar was already known; the rest comes from the revealed part
  out.cvo = bar.cvo; out.cvd = bar.cvo + out.bv - out.sv;
  return out;
}

/** The bars known at the cutoff. An unfinished bar without finer data is left out rather than shown whole. */
export function knownBars(bars, cutoff, { tf, res = tf, root = '', parts = [] }) {
  const i = barAt(bars, cutoff);
  if (i < 0) return [];
  if (barEnd(bars, i, tf, root) <= cutoff) return bars.slice(0, i + 1);
  const out = bars.slice(0, i), part = res < tf ? formingBar(bars[i], parts, cutoff, res) : null;
  if (part) out.push(part);
  return out;
}

// ------------------------------------------------------------------ server answers
/** Paths an indicator may read during replay. Everything else is a snapshot of today. */
const REPLAY_PATHS = new Set(['bars', 'profile', 'heatmap', 'trades', 'bigtrades']);

/** The same request, ending at the cutoff. Null when this path has no history to replay. */
export function guardURL(url, cutoff) {
  const u = new URL(url, 'http://replay.invalid'), path = u.pathname.replace(/^\/api\//, '');
  if (!u.pathname.startsWith('/api/') || !REPLAY_PATHS.has(path)) return null;
  const to = u.searchParams.has('to') ? +u.searchParams.get('to') : Infinity;
  u.searchParams.set('to', String(Math.min(Number.isFinite(to) ? to : Infinity, cutoff - 1)));
  return { path, params: Object.fromEntries(u.searchParams), url: u.pathname + u.search };
}

/**
 * Drops everything an answer holds from the cutoff on. The server returns whole bars and columns, so the one the
 * clock stands in goes too. A daily bar keeps its open once something has traded in it: `tradedSince(t)` says so.
 */
export function guardBody(path, params, body, cutoff, { root = params.symbol, tradedSince = () => false } = {}) {
  if (!body || typeof body !== 'object') return body;
  if (path === 'bars') {
    const tf = +params.tf || 60, out = [];
    for (const b of body.bars || []) {
      if (nextBarTime(b.t, tf, root) <= cutoff) out.push(b);
      else if (tf >= 86400 && b.t < cutoff && tradedSince(b.t)) out.push({ t: b.t, o: b.o, h: b.o, l: b.o, c: b.o, v: 0, bv: 0, sv: 0, n: 0, fp: [] });
    }
    return { ...body, bars: out };
  }
  if (path === 'trades' || path === 'bigtrades') return { ...body, trades: (body.trades || []).filter(t => t[0] < cutoff) };
  if (path === 'heatmap') { const res = body.res || +params.res || 1000; return { ...body, cols: (body.cols || []).filter(c => c.t + res <= cutoff) }; }
  return body; // a profile is summed by the server up to `to`
}

/** A fetch() for IndicatorSources that cannot answer with anything after the clock. */
export function guardedRequest({ clock, tradedSince, request = (...a) => fetch(...a) }) {
  return async (url, options) => {
    const cutoff = clock(), g = guardURL(url, cutoff);
    if (!g) throw new Error('Not available in replay');
    const response = await request(g.url, options);
    if (!response.ok) return response;
    return Response.json(guardBody(g.path, g.params, await response.json(), cutoff, { tradedSince }));
  };
}

// ------------------------------------------------------------------ fetched ahead, shown on time
/** One stretch of time-ordered rows, extended as needed. `load(from, to)` resolves to rows in [from, to). */
export class TimeWindow {
  constructor(load, { time = r => r[0], changed = () => {} } = {}) { Object.assign(this, { load, time, changed }); this.clear(); }
  clear() { this.gen = (this.gen || 0) + 1; this.rows = []; this.from = null; this.to = null; this.busy = null; this.failedAt = 0; this.version = (this.version || 0) + 1; }
  covers(a, b) { return this.from != null && this.from <= a && this.to >= b; }
  /** Load what is missing of [a, b). `ahead`: how much more to take when loading forward. */
  ensure(a, b, ahead = 0) {
    if (!(b > a) || this.covers(a, b) || Date.now() - this.failedAt < 3000) return this.busy || Promise.resolve();
    if (this.busy) { this.again = [a, b, ahead]; return this.busy; }
    const gen = this.gen, apart = this.from == null || a > this.to || b < this.from;
    const end = Math.max(b, Math.min(b + ahead, Date.now())); // time that has not happened yet must be asked for again later
    const jobs = apart ? [[a, end]] : [...(a < this.from ? [[a, this.from]] : []), ...(b > this.to ? [[this.to, end]] : [])];
    this.busy = Promise.all(jobs.map(([x, y]) => this.load(x, y).then(rows => ({ x, y, rows })))).then(parts => {
      if (gen !== this.gen) return;
      if (apart) { this.rows = parts[0].rows; this.from = parts[0].x; this.to = parts[0].y; }
      else for (const p of parts) {
        if (p.y === this.from) { this.rows = p.rows.concat(this.rows); this.from = p.x; } else { this.rows = this.rows.concat(p.rows); this.to = p.y; }
      }
      this.version++;
    }).catch(() => { if (gen === this.gen) this.failedAt = Date.now(); }).finally(() => {
      if (gen !== this.gen) return;
      this.busy = null; const next = this.again; this.again = null;
      this.changed(); if (next) this.ensure(...next);
    });
    return this.busy;
  }
  /** Rows before the cutoff only. */
  before(cutoff, from = -Infinity) {
    const i = from === -Infinity ? 0 : lowerBound(this.rows, from, this.time);
    return this.rows.slice(i, lowerBound(this.rows, cutoff, this.time));
  }
}

const PAGE = { trades: 50000, bars: 5000 };
/** Pages forward through [from, to), since one answer holds a limited number of rows. */
export async function loadAll(api, kind, params, from, to, maxPages = 12) {
  const rows = [], limit = PAGE[kind], time = kind === 'bars' ? r => r.t : r => r[0];
  let at = from;
  for (let page = 0; page < maxPages && at < to; page++) {
    const got = ((await api(kind, { ...params, from: Math.round(at), to: Math.round(to) - 1, limit }))[kind] || []).filter(r => time(r) >= at && time(r) < to);
    if (got.length < limit) { rows.push(...got); return rows; }
    const last = time(got.at(-1)), whole = got.filter(r => time(r) < last); // the last moment may be cut in half
    rows.push(...(whole.length ? whole : got)); at = whole.length ? last : last + 1;
  }
  if (at < to) throw new Error('Too many rows for one replay window');
  return rows;
}

export const BOOK_MAX_AGE = 5000;
const TAPE_BACK = 5 * MINUTE, TAPE_HISTORY = 6 * HOUR, BIG_BACK = 2.5 * 24 * HOUR;

/** Everything a chart or panel reads from its symbol, as it was known at the replay clock. */
export class ReplaySymbol extends Emitter {
  constructor(real, api, tf) {
    super();
    this.real = real; this.api = api; this.root = real.root; this.tf = tf; this.cutoff = -Infinity; this.dayVolLive = 0;
    // today's prices, volume and previous close do not belong to the replayed day
    const { lastPrice, lastTs, dayVolume, prevClose, ...meta } = real.meta; void lastPrice; void lastTs; void dayVolume; void prevClose;
    this.meta = meta;
    const win = (load, event, time) => new TimeWindow(load, { time, changed: () => { this.emit(event); this.emit('loading'); } });
    this.prints = win((a, b) => loadAll(api, 'trades', { symbol: this.root }, a, b), 'tapeload');
    this.bigs = win((a, b) => api('bigtrades', { symbol: this.root, from: Math.round(a), to: Math.round(b) - 1, min: this.bigMin }).then(r => (r.trades || []).filter(t => t[0] >= a && t[0] < b)), 'bigreset');
    this.cols = win((a, b) => api('heatmap', { symbol: this.root, from: Math.round(a), to: Math.round(b) - 1, res: 1000 }).then(r => (r.cols || []).filter(c => c.t >= a && c.t < b)), 'bookload', c => c.t);
    this.off = real.on?.('bigreset', () => { if (this.bigMin !== this._min) { this._min = this.bigMin; const from = this.bigs.from; this.bigs.clear(); if (from != null) this.loadBig(from); } });
    this._min = this.bigMin;
  }
  get tick() { return this.meta.tick; }
  get hasVolume() { return this.meta.kind !== 'INDEX' && this.meta.volumeAvailable !== false; }
  get bigMin() { return this.real.bigMin; }
  setBigMin(v) { this.real.setBigMin(v); }
  get lastTs() { return this.cutoff - 1; }
  cached(key, make) { const c = this._cache ||= {}, stamp = [this.cutoff, this.prints.version, this.bigs.version, this.cols.version].join(); if (c.stamp !== stamp) this._cache = { stamp }; return this._cache[key] ??= make(); }
  get tape() { return this.cached('tape', () => this.prints.before(this.cutoff, this.cutoff - HOUR).slice(-4000)); }
  get tapeHist() { return this.tape; }
  get tapeLoading() { return !!this.prints.busy; }
  fullTape() { return this.cached('full', () => this.prints.before(this.cutoff)); }
  ensureTape(from) { if (this.hasVolume) this.prints.ensure(Math.max(from, this.cutoff - TAPE_HISTORY), this.cutoff, this.ahead); }
  get big() { return this.cached('big', () => this.bigs.before(this.cutoff)); }
  get bigLoadedFrom() { return this.bigs.from ?? Infinity; }
  get bigLoading() { return this.bigs.busy ? 1 : 0; }
  loadBig(from) { if (this.hasVolume && Number.isFinite(this.cutoff)) this.bigs.ensure(Math.max(from, this.cutoff - BIG_BACK), this.cutoff, 2 * HOUR); }
  /** The recorded book: the newest one-second column that was complete at the clock, if it is recent enough. */
  get book() {
    return this.cached('book', () => {
      const col = this.cols.before(this.cutoff - 999).at(-1);
      if (!col || this.cutoff - col.t > BOOK_MAX_AGE || !(col.b.length && col.a.length)) return false;
      return { ts: col.t, bids: [...col.b].sort((x, y) => y[0] - x[0]), asks: [...col.a].sort((x, y) => x[0] - y[0]) };
    }) || null;
  }
  /** 'ready' | 'loading' | 'missing': whether an order book was recorded for this moment. */
  get bookStatus() { return this.book ? 'ready' : this.cols.busy || !this.cols.covers(this.cutoff - BOOK_MAX_AGE, this.cutoff) ? 'loading' : 'missing'; }

  /** A new listener for prints or the book may need data that nobody wanted at the last step. */
  on(event, fn) { const off = super.on(event, fn); if ((event === 'trades' || event === 'book') && !this._wake) this._wake = Promise.resolve().then(() => { this._wake = null; this.wanted?.(); }); return off; }
  listeners(event) { return this._h.get(event)?.size || 0; }
  /** Move the clock. `step` is the usual step in ms, which decides how far ahead to fetch. */
  advance(cutoff, lastPrice, { step = MINUTE, book = false, tape = false, big = false } = {}) {
    const before = this.cutoff; this.cutoff = cutoff; this.lastPrice = lastPrice;
    this.ahead = clamp(step * 30, MINUTE, 30 * MINUTE);
    if (tape && this.hasVolume) this.prints.ensure(cutoff - TAPE_BACK, cutoff, this.ahead);
    if (big && this.bigs.from != null) this.loadBig(this.bigs.from);
    if (book && this.hasVolume) this.cols.ensure(cutoff - BOOK_MAX_AGE, cutoff, step <= 5000 ? 30000 : 0);
    if (this.prints.rows.length > 400000) { this.prints.rows = this.prints.rows.slice(-200000); this.prints.from = this.prints.rows[0][0] + 1; }
    if (this.cols.rows.length > 400) { this.cols.rows = this.cols.rows.slice(-200); this.cols.from = this.cols.rows[0].t; }
    if (cutoff > before && Number.isFinite(before)) {
      const fresh = this.prints.before(cutoff, before); if (fresh.length) this.emit('trades', fresh);
      for (const row of this.bigs.before(cutoff, before)) this.emit('bigtrade', row);
    }
    if (book) this.emit('book', this.book);
  }
  close() { this.off?.(); for (const w of [this.prints, this.bigs, this.cols]) w.clear(); }
}

/** Stands in for the live bar series of one chart. */
export class ReplaySeries extends Emitter {
  constructor(real, api, { res, onRelease = () => {} } = {}) {
    super();
    this.real = real; this.root = real.root; this.tf = real.tf; this.tfms = real.tfms; this.res = res || real.tf;
    this.bars = []; this.ready = true; this.error = null; this.loading = null; this.cutoff = -Infinity; this.onRelease = onRelease;
    this.parts = new TimeWindow((a, b) => loadAll(api, 'bars', { symbol: this.root, tf: this.res, fp: 1 }, a, b), { time: b => b.t, changed: () => this.refresh() });
    this.offs = [real.on('prepend', n => { this.update(this.cutoff); this.emit('prepend', n); }), real.on('reset', () => { this.update(this.cutoff); this.emit('reset'); }), real.on('loading', () => this.emit('loading'))];
  }
  get hasMore() { return this.real.hasMore; }
  get loadingMore() { return this.real.loadingMore; }
  loadMore(want) { return this.real.loadMore(want); }
  setResolution(res) { this.res = Math.min(res, this.tf); this.parts.clear(); }
  refresh() { this.update(this.cutoff); this.emit('update', false); }
  /** Whether the bar the clock stands in could be rebuilt: 'whole' | 'partial' | 'loading' | 'missing'. */
  get state() {
    const all = this.real.bars, i = barAt(all, this.cutoff);
    if (i < 0 || barEnd(all, i, this.tf, this.root) <= this.cutoff) return 'whole';
    return this.bars.at(-1)?.t === all[i].t ? 'partial' : this.parts.covers(all[i].t, this.cutoff) ? 'missing' : 'loading';
  }
  update(cutoff) {
    this.cutoff = cutoff;
    const all = this.real.bars, i = barAt(all, cutoff);
    if (i >= 0 && this.res < this.tf && barEnd(all, i, this.tf, this.root) > cutoff) this.parts.ensure(all[i].t, cutoff, Math.max(this.tfms, this.res * 1000 * 600));
    const n = this.bars.length;
    this.bars = knownBars(all, cutoff, { tf: this.tf, res: this.res, root: this.root, parts: i < 0 ? [] : this.parts.before(cutoff, all[i].t) });
    return this.bars.length - n;
  }
  /** The chart lets go of its series when its symbol or interval changes, or when it closes. */
  release() { for (const f of this.offs) f(); this.offs = []; this.parts.clear(); this.onRelease(); this.real.release(); }
}

// ------------------------------------------------------------------ practice trading
/**
 * A practice account for replay. Orders fill at the last replayed price. Every fill is kept with its replay time, so
 * going back in time also takes back what was done later. Nothing here can reach a broker.
 */
export class PracticeAccount {
  constructor({ balance = 100000, pointValue = 1, commission = 0 } = {}) { this.start = balance; this.pointValue = pointValue; this.commission = commission; this.fills = []; this.replay(); }
  replay() {
    this.position = 0; this.average = 0; this.realized = 0; this.fees = 0; this.trades = [];
    for (const f of this.fills) this.apply(f);
  }
  apply({ ts, side, qty, price }) {
    const fee = this.commission * qty; this.fees += fee;
    const held = this.position, closing = held && Math.sign(held) !== side ? Math.min(Math.abs(held), qty) : 0;
    if (closing) {
      const pnl = (price - this.average) * Math.sign(held) * closing * this.pointValue;
      this.realized += pnl; this.trades.push({ ts, side: Math.sign(held), qty: closing, entry: this.average, exit: price, pnl });
    }
    const opening = qty - closing; this.position = held + side * qty;
    if (opening) this.average = closing || !held ? price : (this.average * Math.abs(held) + price * opening) / (Math.abs(held) + opening);
    if (!this.position) this.average = 0;
  }
  order(side, qty, price, ts) {
    qty = Math.floor(+qty);
    if (!(qty > 0) || !Number.isFinite(price) || !(side === 1 || side === -1)) return null;
    const fill = { ts, side, qty, price }; this.fills.push(fill); this.apply(fill); return fill;
  }
  flatten(price, ts) { return this.position ? this.order(-Math.sign(this.position), Math.abs(this.position), price, ts) : null; }
  /** Forget fills made after the clock. Returns how many were taken back. */
  rewind(cutoff) { const n = this.fills.length; this.fills = this.fills.filter(f => f.ts < cutoff); if (n !== this.fills.length) this.replay(); return n - this.fills.length; }
  open(price) { return this.position && Number.isFinite(price) ? (price - this.average) * this.position * this.pointValue : 0; }
  get balance() { return this.start + this.realized - this.fees; }
  equity(price) { return this.balance + this.open(price); }
  reset(balance = this.start) { this.start = balance; this.fills = []; this.replay(); }
}
