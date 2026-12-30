// Stop runs: a guess, off until it has been checked on real recordings (bench/mbo-stops.js).
//
// Idea: a stop order gets its exchange ID when it is entered but trades only when its price is hit. If IDs are
// handed out in rising order, an aggressor whose ID is lower than the IDs given to new orders some seconds ago
// was entered earlier. If it was also never seen resting in the book, it may have been a waiting stop.
//
// What this cannot know: the feed never says "stop". A limit order repriced from outside the recorded book, an
// order held back by the exchange for another reason, or a type that keeps an old ID looks the same. Stops that
// get a new ID when they trigger are missed. If IDs do not rise with time the test means nothing; that is
// measured all the time, and the tool goes quiet when too few new orders fit.
import { Fifo } from './flow.js';

const r2 = (x) => Math.round(x * 100) / 100;
const digits = /^\d+$/;
/** Compare two decimal IDs of any length without losing digits. */
export const cmpId = (a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
const BUCKET = 250;

export class IdClock {
  constructor(settings) { this.s = settings; this.clear(); }
  clear() { this.q = new Fifo(); this.cur = null; this.n = 0; this.ok = 0; this.refAt = -1; this.ref = null; }

  /** The highest ID given to a new order at least `stopAgeMs` ago. Null while warming up. */
  reference(now) {
    const at = Math.floor(now / BUCKET);
    if (at === this.refAt) return this.ref;
    this.refAt = at;
    let x;
    while ((x = this.q.peek()) && x.t < now - this.s.stopRefMs) { this.q.shift(); this.n -= x.n; this.ok -= x.ok; }
    this.ref = null;
    for (let i = this.q.h; i < this.q.a.length; i++) {
      const b = this.q.a[i];
      if (b.t + BUCKET > now - this.s.stopAgeMs) break;
      if (this.ref === null || cmpId(b.max, this.ref) > 0) this.ref = b.max;
    }
    return this.ref;
  }

  /** A new resting order was seen. */
  note(now, id) {
    if (!digits.test(id)) return;
    const t = Math.floor(now / BUCKET) * BUCKET, ref = this.reference(now);
    if (!this.cur || this.cur.t !== t || !this.q.size) this.q.push(this.cur = { t, max: id, n: 0, ok: 0 });
    if (cmpId(id, this.cur.max) > 0) this.cur.max = id;
    if (ref !== null) { this.cur.n++; this.n++; if (cmpId(id, ref) > 0) { this.cur.ok++; this.ok++; } }
  }

  /** Share of new orders whose ID is higher than the reference: near 1 when IDs rise with time. */
  get ordered() { return this.n ? this.ok / this.n : 0; }

  isOld(now, id) {
    const ref = this.reference(now);
    return ref !== null && this.n >= 20 && this.ordered >= this.s.stopMinOrdered && digits.test(id) && cmpId(id, ref) < 0;
  }
}

export class StopRuns {
  constructor(settings, onEvent) { this.s = settings; this.onEvent = onEvent; this.ids = new IdClock(settings); this.run = new Map(); this.counts = { orders: 0, old: 0, unseen: 0, runs: 0 }; }

  /** g: a finished aggressor order {side, first, last, size, pts, old, unseen}. */
  order(g, now) {
    const s = this.s, c = this.counts;
    c.orders++; if (g.old) c.old++; if (g.unseen) c.unseen++;
    let b = this.run.get(g.side);
    if (b && g.first - b.last > s.stopGapMs) { this._end(b); b = null; }
    if (!g.unseen || !(g.old || s.stopCountUnseen)) { if (b) b.others++; return; }
    if (!b) this.run.set(g.side, (b = { side: g.side, first: g.first, last: g.last, orders: 0, total: 0, others: 0, old: 0, size: 0, pts: [] }));
    b.orders++; b.total += b.others + 1; b.others = 0; b.seen = now;
    if (g.old) b.old++;
    b.first = Math.min(b.first, g.first); b.last = Math.max(b.last, g.last); b.size += g.size;
    for (const p of g.pts) if (!b.pts.includes(p)) b.pts.push(p);
  }

  clock(now) { for (const b of [...this.run.values()]) if (now - b.seen > this.s.stopGapMs + this.s.aggMaxMs) this._end(b); }

  _end(b) {
    this.run.delete(b.side);
    const s = this.s, share = b.orders / b.total;
    if (b.orders < s.stopMinOrders || b.size < s.stopMinSize || b.pts.length < s.stopMinPrices || share < s.stopMinShare) return;
    this.counts.runs++;
    const lo = Math.min(...b.pts), hi = Math.max(...b.pts);
    this.onEvent({ k: 'stoprun', id: `U:${b.side}:${b.first}`, t: b.first, t2: b.last, side: b.side, pt: b.side > 0 ? lo : hi, pt2: b.side > 0 ? hi : lo, size: r2(b.size),
      orders: b.orders, old: b.old, share: r2(share), conf: r2(Math.min(0.5, 0.1 + 0.2 * share + 0.02 * Math.min(10, b.old))), estimate: true });
  }

  clear() { for (const b of [...this.run.values()]) this._end(b); this.ids.clear(); }
}
