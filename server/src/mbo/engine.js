// Follows every resting order by its exchange ID and derives icebergs, sweeps, joined aggressor orders
// and pulling/stacking. Input is price-keyed levels with their order queues plus trades; it knows nothing
// about files, sockets or SQLite.
//
// Accounting for one order:
//   book   size in the last book update           disp   the same, or the assumed refill after an overfill
//   since  traded since that display was seen
//   budget all size it openly showed (first size plus open increases; a refill does not count)
//   traded all size it filled. traded > budget proves size that was never shown: a confirmed iceberg.
// Trades and book updates arrive separately and in either order, so a size drop first uses up `since`,
// and what is left waits `matchMs` for a late print before it counts as pulled.
import { FlowWindows, Fifo, columnRows } from './flow.js';
import { LargeOrders } from './large.js';
import { QueueLog } from './queue.js';
import { StrongLevels } from './strong.js';
import { DepthHistory } from './depth.js';
import { TradeWindows } from './alerts.js';
import { StopRuns } from './stops.js';

const r2 = (x) => Math.round(x * 100) / 100;
const dayOf = (t) => Math.floor(t / 86400e3);
const idOf = (x) => (x === null || x === undefined || x === '' || String(x) === '0' ? null : String(x));

export class MboEngine {
  /** onEvent(event), onColumn({t, b, a}) for saved pulling/stacking history. */
  constructor({ settings, onEvent = () => {}, onColumn = null }) {
    this.s = settings;
    this.onEvent = onEvent;
    this.now = 0;
    this.lossy = false;
    this.counts = { added: 0, resized: 0, filled: 0, pulled: 0, refills: 0, resets: 0, lateTrades: 0, unknownOrder: 0, noAggressor: 0, evicted: 0 };
    this.flow = new FlowWindows(settings, onColumn && ((t, map) => {
      const [lo, hi] = this.nearTouch();
      const rows = columnRows(map, lo, hi);
      if (rows.b.length || rows.a.length) onColumn({ t, ...rows });
    }));
    this.large = settings.largeOn ? new LargeOrders(settings, (e) => this.onEvent(e)) : null;
    this.strong = settings.strongOn ? new StrongLevels(settings, (e) => this.onEvent(e)) : null;
    this.depth = new DepthHistory(settings, settings.liqTicks);
    this.tradeWin = new TradeWindows(settings);
    this.stops = settings.stopOn ? new StopRuns(settings, (e) => this.onEvent(e)) : null;
    this.queueLog = new QueueLog(settings.queueLogMax);
    this._clear();
  }

  _clearBook() {
    this.queueLog.clear(); this.knownAt = this.now;
    this.known = false; this.loading = false;
    this.limit = Infinity;        // ticks from the touch still tracked after an eviction
    this.bids = new Map(); this.asks = new Map();
    this.orders = new Map(); this.early = new Map();
    this.pends = new Fifo(); this.gone = new Fifo(); this.settle = new Fifo();
  }

  _clear() {
    this._clearBook();
    this.groups = new Map(); this.groupQ = new Fifo();
    this.chains = new Map();
    this.stamp = 0;
  }

  /** Continuity is lost: forget every order, age and window, and say so. */
  reset(reason, ms = this.now) {
    if (ms > this.now) this.now = ms;
    this._finishAll();
    this.stops?.clear();
    this.large?.clear(this.now);
    this.strong?.clear(this.now);
    this.depth.gap(this.now);
    this.flow.flush();
    this._clear();
    this.flow.clear();
    this.tradeWin.clear(this.now);
    this.counts.resets++;
    this.lastReset = { t: this.now, reason };
    this.onEvent({ k: 'reset', id: `R:${this.now}:${reason}`, t: this.now, t2: this.now, reason });
  }

  _finishAll() {
    for (const g of new Set([...this.groupQ.a.slice(this.groupQ.h), ...this.groups.values()])) this._closeGroup(g);
    for (const o of this.orders.values()) if (o.ice) this._emitIce(o, false);
  }

  /** The next levels loaded with `level` are a full known book, replacing whatever is held; ages start unknown. */
  begin(ms) {
    if (ms > this.now) this.now = ms;
    for (const o of this.orders.values()) if (o.ice) this._emitIce(o, false);
    this._clearBook();
    this.loading = true;
  }
  end() { this.loading = false; this.known = true; this.knownAt = this.now; }

  // ---------------- time ----------------
  clock(ms) {
    if (ms <= this.now) return;
    this.now = ms;
    let x;
    while ((x = this.pends.peek()) && x.due <= ms) this._pulled(this.pends.shift());
    while ((x = this.settle.peek()) && x.due <= ms) { this.settle.shift(); x.o.settling = false; if (x.o.traded > x.o.budget) this._emitIce(x.o, true); }
    while ((x = this.gone.peek()) && (x.due <= ms || this.gone.size > this.s.maxOrders / 2)) this._forget(this.gone.shift());
    while ((x = this.groupQ.peek()) && x.due <= ms) {
      this.groupQ.shift();
      const due = x.seen + this.s.aggGapMs + this.s.matchMs * 2; // fills seen since: look again later
      if (due > ms) { x.due = due; this.groupQ.push(x); } else this._closeGroup(x);
    }
    for (const [id, e] of this.early) { if (ms - e.t <= this.s.matchMs) break; this.early.delete(id); }
    this.flow.advance(ms);
    this.tradeWin.advance(ms);
    this.large?.flush(ms);
    this.strong?.clock(this, ms);
    this.stops?.clock(ms);
    this.depth.clock(this, ms);
  }

  // ---------------- book ----------------
  side(bid) { return bid ? this.bids : this.asks; }

  /**
   * One price level with its whole queue: rows [{exchange_order_id, quantity}], empty when the level is gone.
   * `complete` false means the recorder listed only part of the queue, so a missing ID proves nothing.
   */
  level(bid, pt, rows, complete = true) {
    const side = this.side(bid);
    let L = side.get(pt);
    if (!L && !rows.length) return;
    let baseline = this.loading || (!this.known && !L);
    if (!L && this.limit !== Infinity) {
      const d = this._distance(bid, pt);
      if (d > this.limit) return;
      if (d > this.s.flowTicks) baseline = true; // may have rested here unseen
    }
    if (!L) side.set(pt, (L = []));
    const stamp = ++this.stamp, next = [];
    for (const r of rows) {
      const q = +r.quantity, id = String(r.exchange_order_id);
      if (!(q > 0)) continue;
      let o = this.orders.get(id);
      if (o && o.pt === pt && o.bid === bid) {
        if (o.stamp === stamp) continue;          // the same ID twice in one queue
        this._resize(o, q, baseline);
      } else o = this._add(id, bid, pt, q, baseline, o);
      o.stamp = stamp;
      next.push(o);
    }
    for (const o of L) if (o.stamp !== stamp && !o.gone) { if (complete) this._remove(o); else next.push(o); }
    if (next.length) { next.partial = !complete; side.set(pt, next); } else side.delete(pt);
    if (this.orders.size > this.s.maxOrders) this._evict();
  }

  _add(id, bid, pt, q, baseline, prior) {
    const now = this.now;
    if (prior && !prior.gone) this._remove(prior);        // same ID at a new price: repriced
    const o = {
      id, bid, pt, book: q, disp: q, since: 0, shown: q, budget: q, traded: 0,
      born: prior ? prior.born : now, aged: prior ? prior.aged : !baseline, queuedAt: now, whole: !baseline,
      refills: 0, inBook: false, over: false, firstFill: 0, lastFill: 0,
      pend: null, gone: false, goneAt: 0, settling: false, ice: null, stamp: 0, prior: prior && prior.pend ? prior : null,
    };
    if (prior) prior.prior = null;
    const e = this.early.get(id);
    if (e && e.pt === pt && now - e.t <= this.s.matchMs) { // its fills printed before the book showed it
      o.traded = e.qty; o.budget = q + e.qty; o.since = Math.min(e.qty, q); o.firstFill = e.ts; o.lastFill = e.ts;
      this.early.delete(id);
    }
    this.orders.set(id, o);
    this.large?.shown(o, now);
    if (baseline) return o;
    this.counts.added++;
    if (!prior) this.stops?.ids.note(now, id);
    this.flow.push(now, bid, pt, q);
    this._life('added', o, q);
    this._chainAdd(o);
    return o;
  }

  _resize(o, q, baseline) {
    o.book = q;
    if (o.gone) return this._back(o, q, baseline);
    if (o.over) {                                          // traded past its display and still resting
      o.over = false; o.inBook = true; o.disp = q; o.since = 0; // the refill's true size is only known now
      if (q > o.shown) { o.budget += q - o.shown; o.shown = q; }
      this.large?.shown(o, this.now);
      return;
    }
    const d = q - o.disp;
    if (d < 0) {
      const used = Math.min(o.since, -d);
      o.since -= used; o.disp = q;
      if (-d > used) this._pend(o, -d - used);
    } else if (d > 0) {
      if (o.since > 0 && o.since >= o.disp && q <= o.shown) this._refill(o, q);
      else this._grow(o, d, q, baseline);
    }
  }

  _grow(o, d, q, baseline) {
    const had = o.disp - o.since;
    o.budget += d; o.disp = q;
    if (q > o.shown) o.shown = q;
    this.large?.shown(o, this.now);
    if (baseline) return;
    if (o.pend) { const x = Math.min(o.pend.qty, d); o.pend.qty -= x; d -= x; if (!o.pend.qty) o.pend = null; } // a flicker, not a pull
    if (d <= 0) return;
    this.queueLog.push(this.now, o.bid, o.pt, o.queuedAt, had, QueueLog.MOVED);
    o.queuedAt = this.now;                                 // a larger order loses its place
    this.counts.resized++;
    this.flow.push(this.now, o.bid, o.pt, d);
    this._life('resized', o, d);
  }

  _refill(o, q) {
    o.refills++; o.inBook = true; o.since = 0; o.disp = q; o.queuedAt = this.now;
    if (q > o.shown) { o.budget += q - o.shown; o.shown = q; }
    this.large?.shown(o, this.now);
    this.counts.refills++;
  }

  /** An ID that had left this price is back. */
  _back(o, q, baseline) {
    o.gone = false;
    if (o.pend) {
      o.disp = o.pend.qty; o.since = 0; o.pend.qty = 0; o.pend = null;
      if (q !== o.disp) this._resize(o, q, baseline);
    } else if (o.filled) this._refill(o, q);
    else { o.disp = 0; o.since = 0; this._grow(o, q, q, baseline); }
  }

  _remove(o) {
    const left = o.over ? 0 : o.disp - Math.min(o.since, o.disp); // after an overfill `disp` is only assumed
    o.disp = 0; o.since = 0; o.gone = true; o.goneAt = this.now; o.over = false;
    o.filled = left <= 0 && o.traded > 0;
    if (left > 0) this._pend(o, left); else if (o.filled) this._filled(o);
    this.gone.push({ o, due: this.now + this.s.goneKeepMs });
  }

  _pend(o, qty) {
    if (o.pend) { o.pend.qty += qty; return; }
    this.pends.push(o.pend = { o, qty, due: this.now + this.s.matchMs });
  }

  _pulled(p) {
    const o = p.o;
    if (o.pend === p) o.pend = null;
    if (!(p.qty > 0)) return;
    this.counts.pulled++;
    this.flow.push(this.now, o.bid, o.pt, -p.qty);
    this._life('pulled', o, p.qty);
    this.large?.pulled(o, p.qty, this.now);
    this.queueLog.push(this.now, o.bid, o.pt, o.queuedAt, p.qty, QueueLog.PULLED);
    if (o.gone && !o.traded && this.orders.get(o.id) === o) { this.orders.delete(o.id); this.large?.forget(o); }
  }

  _filled(o) {
    this.counts.filled++;
    this.large?.filled(o, this.now);
    if (!o.ice) this._chainFilled(o);
  }

  _forget({ o }) {
    if (!o.gone || this.now - o.goneAt < this.s.goneKeepMs && this.gone.size <= this.s.maxOrders / 2) return;
    if (o.ice) { this._emitIce(o, false); o.ice = null; }
    this.large?.forget(o);
    if (this.orders.get(o.id) === o) this.orders.delete(o.id);
  }

  // ---------------- trades ----------------
  /** side: +1 buy aggressor, -1 sell aggressor. ts: exchange time. */
  trade({ ts, pt, size, side, agg, oid }) {
    const bid = side < 0, rid = idOf(oid);
    this.tradeWin.push(this.now, bid, pt, size);
    let o = rid ? this.orders.get(rid) : null, hidden = 0;
    if (o && (o.pt !== pt || o.bid !== bid)) o = o.prior && o.prior.pt === pt && o.prior.bid === bid ? o.prior : null;
    if (o) hidden = this._fill(o, size, ts);
    else {
      this.counts.unknownOrder++;
      if (rid) {
        const e = this.early.get(rid);
        if (e && e.pt === pt) e.qty += size;
        else { this.early.delete(rid); this.early.set(rid, { pt, qty: size, t: this.now, ts }); }
        if (this.early.size > 5000) this.early.delete(this.early.keys().next().value);
      }
    }
    this._group({ ts, pt, size, side, agg: idOf(agg) }, o, hidden);
  }

  /** Returns the part of the fill that the book was not showing. */
  _fill(o, size, ts) {
    const s = this.s;
    let left = size, hidden = 0, before = o.queuedAt;
    o.traded += size; o.lastFill = Math.max(o.lastFill, ts); if (!o.firstFill) o.firstFill = ts;
    if (o.pend) {                                          // the book showed this fill first
      const x = Math.min(o.pend.qty, left);
      o.pend.qty -= x; left -= x;
      if (!(o.pend.qty > 0)) { o.pend = null; if (o.gone) { o.filled = true; this._filled(o); } }
    }
    if (left > 0) {
      const rest = o.gone ? 0 : Math.max(0, o.disp - o.since);
      if (left <= rest) o.since += left;
      else if (o.gone && o.traded <= o.budget) this.counts.lateTrades++; // printed after it was counted as pulled
      else {
        hidden = left - rest;
        const n = Math.ceil(hidden / o.shown);
        o.refills += n; this.counts.refills += n;
        if (!o.gone) { o.queuedAt = this.now; o.disp = o.shown; o.since = hidden - (n - 1) * o.shown; o.over = true; }
      }
    }
    if (o.shown >= s.lifeMinSize) this._life('traded', o, size, ts);
    this.large?.traded(o, size, this.now);
    this.queueLog.push(this.now, o.bid, o.pt, before, size - hidden, QueueLog.TRADED);
    this.queueLog.push(this.now, o.bid, o.pt, this.now, hidden, QueueLog.TRADED); // a refill stands at the back
    // Wait before judging: an open increase that explains the size may still be on its way.
    if (o.traded > o.budget && !o.settling) { o.settling = true; this.settle.push({ o, due: this.now + s.matchMs }); }
    return hidden;
  }

  _group(f, o, hidden) {
    if (!f.agg) { this.counts.noAggressor++; return; }
    const s = this.s;
    let g = this.groups.get(f.agg);
    if (g && (g.side !== f.side || Math.abs(f.ts - g.last) > s.aggGapMs || f.ts - g.first > s.aggMaxMs)) g = null; // reused ID
    if (!g) {
      g = { agg: f.agg, side: f.side, first: f.ts, last: f.ts, size: 0, value: 0, fills: 0, pts: [], parts: [], seen: this.now, due: this.now + s.aggGapMs + s.matchMs * 2 };
      if (this.stops) { g.old = this.stops.ids.isOld(this.now, f.agg); g.unseen = !this.orders.has(f.agg); }
      this.groups.set(f.agg, g); this.groupQ.push(g);
      if (this.groupQ.size > 50000) this._closeGroup(this.groupQ.shift());
    }
    g.seen = this.now; g.last = Math.max(g.last, f.ts); g.first = Math.min(g.first, f.ts);
    g.size += f.size; g.value += f.size * f.pt; g.fills++;
    if (!g.pts.includes(f.pt)) g.pts.push(f.pt);
    if (o && g.parts.length < 5000) g.parts.push({ o, size: f.size, hidden });
  }

  _closeGroup(g) {
    if (g.closed) return;
    g.closed = true;
    if (this.groups.get(g.agg) === g) this.groups.delete(g.agg);
    const s = this.s, lo = g.pts.reduce((a, b) => Math.min(a, b)), hi = g.pts.reduce((a, b) => Math.max(a, b));
    let iceberg = 0, hidden = 0;
    for (const p of g.parts) if (p.o.ice || p.o.wasIce) { iceberg += p.size; hidden += p.hidden; }
    const base = { t: g.first, t2: g.last, side: g.side, size: r2(g.size), fills: g.fills, agg: g.agg };
    const from = g.side > 0 ? lo : hi, to = g.side > 0 ? hi : lo;
    if (g.pts.length >= s.sweepMinPrices && g.size >= s.sweepMinSize) {
      this.onEvent({ k: 'sweep', id: `S:${g.agg}:${g.side}:${g.first}`, ...base, pt: from, pt2: to, prices: g.pts.length });
    }
    this.stops?.order(g, this.now);
    if (g.size >= s.orderMinSize || iceberg > 0) {
      this.onEvent({ k: 'order', id: `O:${g.agg}:${g.side}:${g.first}`, ...base, pt: from, pt2: to, vwapPt: Math.round(g.value / g.size * 1e4) / 1e4,
        iceberg: r2(iceberg), ordinary: r2(g.size - iceberg), hidden: r2(hidden) });
    }
  }

  // ---------------- icebergs ----------------
  _emitIce(o, active) {
    if (o.gone && active && this.now - o.goneAt > this.s.matchMs) active = false;
    const resting = o.gone ? 0 : Math.max(0, o.disp - o.since);
    const refills = Math.max(1, o.refills);
    // The ID is proof of hidden size only if every open increase was recorded; seeing the refill rest in the
    // book, and seeing it more than once, makes a missed increase unlikely.
    let conf = 0.7 + (o.inBook ? 0.15 : 0) + 0.05 * Math.min(3, refills - 1);
    if (!o.whole) conf -= 0.1;                             // its first size was never seen
    if (this.lossy) conf -= this.s.lossyPenalty;
    o.ice ||= { t: o.firstFill }; o.wasIce = true;
    this.onEvent({
      k: 'iceberg', id: `I:${o.id}:${o.bid ? 'b' : 'a'}${o.pt}:${dayOf(o.ice.t)}`, t: o.ice.t, t2: o.lastFill, side: o.bid ? 1 : -1, pt: o.pt,
      status: 'confirmed', refills, shown: o.shown, size: r2(o.traded), hidden: r2(Math.max(0, o.traded + resting - o.budget)),
      conf: r2(Math.min(1, Math.max(0, conf))), active, oid: o.id,
    });
  }

  // A chain is one price where a filled order is replaced at once by another of the same size.
  _chainFilled(o) {
    const s = this.s, key = `${o.bid ? 'b' : 'a'}${o.pt}`;
    let c = this.chains.get(key);
    if (c && c.waiting && this.now - c.at > s.likelyRefillMs) c = null;
    if (c && !c.waiting && c.cur !== o.id) { if (this.now - c.at <= s.likelyIdleMs) return; c = null; }
    if (!c) {
      if (o.shown < s.likelyMinShown) return;
      c = { size: o.shown, refills: 0, traded: 0, t: o.firstFill, waits: 0 };
      this.chains.delete(key); this.chains.set(key, c);
      if (this.chains.size > 2000) this.chains.delete(this.chains.keys().next().value);
    }
    c.waiting = true; c.at = this.now; c.cur = o.id; c.traded += o.traded; c.last = o.lastFill;
    if (c.refills >= s.likelyMinRefills) this._emitChain(c, o);
  }

  _chainAdd(o) {
    const c = this.chains.get(`${o.bid ? 'b' : 'a'}${o.pt}`);
    if (!c || !c.waiting || o.disp !== c.size || this.now - c.at > this.s.likelyRefillMs) return;
    c.waits += this.now - c.at; c.refills++; c.waiting = false; c.cur = o.id; c.at = this.now;
    if (c.refills >= this.s.likelyMinRefills) this._emitChain(c, o);
  }

  _emitChain(c, o) {
    let conf = 0.25 + 0.1 * Math.min(5, c.refills) + 0.05 * Math.min(2, Math.log2(c.size)) + (c.waits / c.refills <= 100 ? 0.1 : 0);
    if (this.lossy) conf -= this.s.lossyPenalty;
    this.onEvent({
      k: 'iceberg', id: `L:${o.bid ? 'b' : 'a'}${o.pt}:${c.t}`, t: c.t, t2: c.last, side: o.bid ? 1 : -1, pt: o.pt,
      status: 'likely', refills: c.refills, shown: c.size, size: r2(c.traded), hidden: r2(c.refills * c.size),
      conf: r2(Math.min(0.85, Math.max(0, conf))), active: true, oid: null,
    });
  }

  // ---------------- order life ----------------
  _life(what, o, qty, t = this.now) {
    if (Math.max(o.shown, qty) < this.s.lifeMinSize) return;
    this.onEvent({ k: 'life', id: `F:${o.id}:${what}:${t}:${r2(o.traded)}`, t, t2: t, side: o.bid ? 1 : -1, pt: o.pt, size: r2(qty),
      what, oid: o.id, left: r2(o.gone ? 0 : Math.max(0, o.disp - o.since)), age: o.aged ? this.now - o.born : null });
  }

  /** Orders resting at one price, front of the queue first. `age` is null when the order was there before we were. */
  queue(bid, pt) {
    return (this.side(bid).get(pt) || []).map((o) => ({ oid: o.id, size: o.disp, traded: o.traded, age: o.aged ? this.now - o.born : null, seenFor: this.now - o.born }));
  }

  /** True when the queue at this price is exactly `rows`, by ID and size. */
  matches(bid, pt, rows) {
    const L = this.side(bid).get(pt) || [];
    const seen = new Set();
    let i = 0;
    for (const r of rows) {
      const id = String(r.exchange_order_id);
      if (!(+r.quantity > 0) || seen.has(id)) continue; // `level` ignores these too
      seen.add(id);
      const o = L[i++];
      if (!o || o.id !== id || o.book !== +r.quantity) return false;
    }
    return i === L.length;
  }

  /** Best bid and ask prices in ticks (null when that side is empty). */
  touch() {
    let b = null, a = null;
    for (const pt of this.bids.keys()) if (b === null || pt > b) b = pt;
    for (const pt of this.asks.keys()) if (a === null || pt < a) a = pt;
    return { b, a };
  }

  nearTouch() {
    const { b, a } = this.touch(), n = this.s.flowTicks;
    if (b === null && a === null) return [-Infinity, Infinity];
    return [(b ?? a) - n, (a ?? b) + n];
  }

  icebergs() {
    return [...this.orders.values()].filter((o) => o.ice).length;
  }

  // ---------------- memory limit ----------------
  _distance(bid, pt) { const { b, a } = this.touch(); const x = bid ? b : a; return x === null ? 0 : Math.abs(pt - x); }

  /** Too many orders: drop the prices farthest from the touch until a fifth of the room is free again. */
  _evict() {
    const { b, a } = this.touch(), all = [];
    for (const [pt, L] of this.bids) all.push([Math.abs(pt - b), true, pt, L]);
    for (const [pt, L] of this.asks) all.push([Math.abs(pt - a), false, pt, L]);
    all.sort((x, y) => y[0] - x[0]);
    for (const [d, bid, pt, L] of all) {
      if (this.orders.size <= this.s.maxOrders * 0.8 || d <= 1) break;
      for (const o of L) if (this.orders.get(o.id) === o) { this.orders.delete(o.id); this.large?.lost(o, this.now); }
      this.side(bid).delete(pt);
      this.limit = Math.max(1, d - 1);
      this.counts.evicted += L.length;
    }
  }
}
