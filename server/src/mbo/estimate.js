// Estimates for feeds that give sizes per price but no order IDs. Everything emitted here carries
// `estimate: true`: a size change can hide several orders, and prints are volume steps between quotes.
import { FlowWindows, Fifo, columnRows } from './flow.js';
import { LargeLevels } from './large.js';
import { DepthHistory } from './depth.js';
import { TradeWindows } from './alerts.js';

const r2 = (x) => Math.round(x * 100) / 100;
const keyOf = (bid, pt) => pt * 2 + (bid ? 1 : 0);

export class EstimateEngine {
  constructor({ settings, onEvent = () => {}, onColumn = null }) {
    this.s = settings; this.onEvent = onEvent;
    this.now = 0;
    this.counts = { trades: 0, books: 0, crossed: 0, resets: 0 };
    this.flow = new FlowWindows(settings, onColumn && ((t, map) => {
      const [lo, hi] = this.nearTouch();
      const rows = columnRows(map, lo, hi);
      if (rows.b.length || rows.a.length) onColumn({ t, ...rows });
    }));
    this.large = settings.largeOn ? new LargeLevels(settings, (e) => this.onEvent(e)) : null;
    this.tradeWin = new TradeWindows(settings);
    this.depth = new DepthHistory(settings, settings.estLiqTicks);
    this._clear();
  }

  _clear() {
    this.bids = null; this.asks = null; this.levels = 0; this.bookAt = 0;
    this.credits = new Map(); this.pends = new Map(); this.pendQ = new Fifo();
    this.reloads = new Map(); this.burst = null;
  }

  get known() { return !!this.bids; }

  reset(reason, ms = this.now) {
    if (ms > this.now) this.now = ms;
    this._endBurst();
    this.large?.clear(this.now);
    this.depth.gap(this.now);
    this.flow.flush(); this._clear(); this.flow.clear(); this.tradeWin.clear(this.now);
    this.counts.resets++; this.lastReset = { t: this.now, reason };
    this.onEvent({ k: 'reset', id: `R:${this.now}:${reason}`, t: this.now, t2: this.now, reason, estimate: true });
  }

  clock(ms) {
    if (ms <= this.now) return;
    this.now = ms;
    let p;
    while ((p = this.pendQ.peek()) && p.due <= ms) {
      this.pendQ.shift();
      if (this.pends.get(p.key) === p) this.pends.delete(p.key);
      if (p.qty > 0) { this.flow.push(ms, p.bid, p.pt, -p.qty); this.large?.pulled(p.bid, p.pt, p.qty); }
    }
    if (this.burst && ms - this.burst.seen > this.s.burstGapMs) this._endBurst();
    this.flow.advance(ms);
    this.tradeWin.advance(ms);
    this.large?.clock(ms);
    if (ms - this.bookAt <= this.s.estGapMs) this.depth.clock(this, ms); // an old book is not today's depth
  }

  // ---------------- book ----------------
  /** b: {bids, asks} rows [pt, size, ...] best first; depthLevels is how many the feed shows. */
  book(b, ms) {
    this.clock(ms);
    this.counts.books++;
    const bids = b.bids || [], asks = b.asks || [], levels = b.depthLevels || Math.max(bids.length, asks.length);
    if (bids.length && asks.length && bids[0][0] >= asks[0][0]) { this.counts.crossed++; this.bids = this.asks = null; return; }
    const late = this.bookAt && ms - this.bookAt > this.s.estGapMs;
    if (late) this.reset('gap', ms);
    const fresh = !this.bids || this.levels !== levels;   // another depth shows other prices: nothing to compare
    const nb = new Map(bids.map((r) => [r[0], r[1]])), na = new Map(asks.map((r) => [r[0], r[1]]));
    if (!fresh) { this._side(true, this.bids, nb, levels); this._side(false, this.asks, na, levels); }
    this.bids = nb; this.asks = na; this.levels = levels; this.bookAt = ms;
    this.large?.side(true, nb, levels, ms); this.large?.side(false, na, levels, ms);
  }

  _side(bid, was, is, levels) {
    // A price that scrolled past the last shown level did not change; compare only what both books can show.
    const edge = (m) => {
      if (m.size < levels) return bid ? -Infinity : Infinity;
      let x = bid ? Infinity : -Infinity;
      for (const pt of m.keys()) x = bid ? Math.min(x, pt) : Math.max(x, pt);
      return x;
    };
    const e1 = edge(was), e2 = edge(is), inside = (pt) => (bid ? pt >= Math.max(e1, e2) : pt <= Math.min(e1, e2));
    for (const [pt, size] of is) if (inside(pt)) this._change(bid, pt, was.get(pt) || 0, size);
    for (const [pt, size] of was) if (!is.has(pt) && inside(pt)) this._change(bid, pt, size, 0);
  }

  _change(bid, pt, was, is) {
    if (was === is) return;
    const key = keyOf(bid, pt), p = this.pends.get(key);
    if (is < was) {
      let red = was - is;
      const c = this.credits.get(key);
      if (c && this.now - c.t <= this.s.estMatchMs) { const x = Math.min(c.qty, red); c.qty -= x; red -= x; }
      if (red > 0) {
        if (p) p.qty += red;
        else { const n = { key, bid, pt, qty: red, due: this.now + this.s.estMatchMs }; this.pends.set(key, n); this.pendQ.push(n); }
      }
      return;
    }
    let add = is - was;
    if (p) { const x = Math.min(p.qty, add); p.qty -= x; add -= x; }
    if (add > 0) this.flow.push(this.now, bid, pt, add);
    const r = this.reloads.get(key);
    if (r && this.now - r.last <= this.s.reloadIdleMs) {
      if (r.traded > r.seen) { r.refills++; r.seen = r.traded; }
      this._reload(bid, pt, r, is);
    }
  }

  _reload(bid, pt, r, size) {
    const s = this.s;
    if (!(r.shown > 0) || r.refills < s.reloadMinRefills || r.traded < s.reloadMinRatio * r.shown || size < r.shown / 2) return;
    const conf = Math.min(0.5, 0.2 + 0.05 * r.refills + 0.05 * (r.traded / r.shown - s.reloadMinRatio));
    this.onEvent({ k: 'iceberg', id: `P:${bid ? 'b' : 'a'}${pt}:${r.t}`, t: r.t, t2: r.lastTs, side: bid ? 1 : -1, pt, status: 'possible',
      refills: r.refills, shown: r2(r.shown), size: r2(r.traded), hidden: r2(r.traded - r.shown), conf: r2(conf), active: true, oid: null, estimate: true });
  }

  // ---------------- prints ----------------
  trade({ ts, pt, size, side }, ms) {
    this.clock(ms);
    this.counts.trades++;
    const s = this.s, bid = side < 0, key = keyOf(bid, pt), book = bid ? this.bids : this.asks;
    let left = size;
    this.tradeWin.push(this.now, bid, pt, size);
    const p = this.pends.get(key);
    if (p) { const x = Math.min(p.qty, left); p.qty -= x; left -= x; }
    if (left > 0) {
      let c = this.credits.get(key);
      if (!c || ms - c.t > s.estMatchMs) { this.credits.delete(key); this.credits.set(key, (c = { qty: 0, t: ms })); }
      c.qty += left; c.t = ms;
      if (this.credits.size > 2000) this.credits.delete(this.credits.keys().next().value);
    }
    let r = this.reloads.get(key);
    if (!r || ms - r.last > s.reloadIdleMs) {
      this.reloads.delete(key);
      this.reloads.set(key, (r = { t: ts, shown: (book?.get(pt) || 0) + (p ? Math.min(size, size - left) : 0), traded: 0, seen: 0, refills: 0 }));
      if (this.reloads.size > 2000) this.reloads.delete(this.reloads.keys().next().value);
    }
    this.large?.traded(bid, pt, size);
    r.traded += size; r.last = ms; r.lastTs = ts; r.shown = Math.max(r.shown, book?.get(pt) || 0);

    const b = this.burst, last = b && b.pts[b.pts.length - 1];
    if (b && b.side === side && ms - b.seen <= s.burstGapMs && ms - b.at <= s.burstMaxMs && (side > 0 ? pt >= last : pt <= last)) {
      if (pt !== last) b.pts.push(pt);
      b.seen = ms; b.last = ts; b.size += size; b.fills++;
    } else {
      this._endBurst();
      this.burst = { side, at: ms, seen: ms, first: ts, last: ts, pts: [pt], size, fills: 1 };
    }
  }

  _endBurst() {
    const b = this.burst;
    this.burst = null;
    if (!b || b.pts.length < this.s.burstMinPrices) return;
    this.onEvent({ k: 'sweep', id: `B:${b.first}:${b.at}:${b.side}:${b.pts[0]}`, t: b.first, t2: b.last, side: b.side, pt: b.pts[0], pt2: b.pts[b.pts.length - 1],
      prices: b.pts.length, size: r2(b.size), fills: b.fills, agg: null, estimate: true });
  }

  side(bid) { return (bid ? this.bids : this.asks) || new Map(); }

  nearTouch() {
    const n = this.s.flowTicks, { b, a } = this.touch();
    if (b === null && a === null) return [-Infinity, Infinity];
    return [(b ?? a) - n, (a ?? b) + n];
  }

  /** Best bid and ask prices in ticks (null when that side is empty). */
  touch() {
    let b = null, a = null;
    for (const pt of this.bids?.keys() || []) if (b === null || pt > b) b = pt;
    for (const pt of this.asks?.keys() || []) if (a === null || pt < a) a = pt;
    return { b, a };
  }
}
