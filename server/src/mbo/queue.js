// The queue at each price, and where an order placed at time T would stand in it.
// Orders rest in the order the feed lists them. For the hypothetical order the question is which of them were
// there at T: `queuedAt` is when an order joined its place (being made larger, or refilled, sends it to the back).
// A ring of what left each price since then tells traded volume from cancelled volume ahead of it.
import { VIEW_ARGS } from './views.js';

const r2 = (x) => Math.round(x * 100) / 100;
const TRADED = 1, PULLED = 2, MOVED = 3;      // MOVED: went to the back of the same queue
const rest = (o) => Math.max(0, o.disp - o.since);

export class QueueLog {
  constructor(max) { this.cap = Math.max(16, Math.floor(max)); this.clear(); }
  clear() { this.n = 0; this.a = null; this.lostTo = 0; }
  /** Something left the queue: its size, and when that order had joined. */
  push(now, bid, pt, joined, qty, what) {
    if (!(qty > 0)) return;
    this.a ||= new Float64Array(this.cap * 5);
    const i = (this.n % this.cap) * 5, a = this.a;
    if (this.n >= this.cap) this.lostTo = a[i];
    a[i] = now; a[i + 1] = pt * 2 + (bid ? 1 : 0); a[i + 2] = joined; a[i + 3] = qty; a[i + 4] = what;
    this.n++;
  }
  /** Size that left since T: {traded, pulled, moved} of orders ahead, and `behind`, traded from orders after T. */
  since(bid, pt, T) {
    const out = { traded: 0, pulled: 0, moved: 0, behind: 0 }, a = this.a, key = pt * 2 + (bid ? 1 : 0);
    for (let k = this.n - 1; k >= Math.max(0, this.n - this.cap); k--) {
      const i = (k % this.cap) * 5;
      if (a[i] < T) break;
      if (a[i + 1] !== key) continue;
      if (a[i + 2] > T) { if (a[i + 4] === TRADED) out.behind += a[i + 3]; }
      else out[a[i + 4] === TRADED ? 'traded' : a[i + 4] === PULLED ? 'pulled' : 'moved'] += a[i + 3];
    }
    return out;
  }
}
Object.assign(QueueLog, { TRADED, PULLED, MOVED });

/** Standing now of an order placed at time T (our receive time) behind everything then at the price. */
export function placed(eng, { side, pt, t }) {
  const bid = side > 0, T = Math.min(t ?? eng.now, eng.now), out = { side, pt, t: T };
  if (!eng.known) return { ...out, ok: false, reason: 'The book is not known right now.' };
  if (T < eng.knownAt) return { ...out, ok: false, reason: 'The queue at that time is not known: the book was loaded again after it.' };
  if (T < eng.queueLog.lostTo) return { ...out, ok: false, reason: 'Too long ago: what left the queue since then is no longer held.' };
  let size = 0, orders = 0, waiting = 0;
  const L = eng.side(bid).get(pt) || [];
  for (const o of L) if (o.queuedAt <= T && rest(o) > 0) { size += rest(o); orders++; }
  for (const p of eng.pends.a.slice(eng.pends.h)) if (p.qty > 0 && p.o.bid === bid && p.o.pt === pt && p.o.queuedAt <= T) waiting += p.qty;
  const x = eng.queueLog.since(bid, pt, T);
  return { ...out, ok: true, ahead: r2(size), ordersAhead: orders, aheadAtStart: r2(size + waiting + x.traded + x.pulled + x.moved), traded: r2(x.traded), pulled: r2(x.pulled), movedBack: r2(x.moved),
    waiting: r2(waiting), tradedBehind: r2(x.behind), reached: x.behind > 0, complete: !L.partial && !L.some((o) => !o.whole && o.queuedAt > eng.knownAt) };
}

export function queueView(eng, { levels, orders, pt, place }) {
  const now = eng.now, out = { t: now || null, ready: !!eng.known };
  for (const [k, bid] of [['b', true], ['a', false]]) {
    const side = eng.side(bid), pts = pt !== null ? (side.has(pt) ? [pt] : []) : [...side.keys()].sort((x, y) => (bid ? y - x : x - y)).slice(0, levels);
    out[k] = pts.map((p) => {
      const L = side.get(p).filter((o) => rest(o) > 0);
      return { pt: p, size: r2(L.reduce((s, o) => s + rest(o), 0)), orders: L.length, complete: !side.get(p).partial,
        rows: L.slice(0, orders).map((o) => [o.id, r2(rest(o)), o.aged ? now - o.born : null, now - o.born]) };
    });
  }
  if (place) out.place = placed(eng, place);
  return out;
}

const int = (v, def, lo, hi, name) => {
  if (v === undefined || v === null || v === '') return def;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`bad ${name}`);
  return Math.min(hi, Math.max(lo, Math.floor(n)));
};

VIEW_ARGS.queue = (q, estimate) => {
  if (estimate) throw new Error('queue needs order IDs, which this feed does not have');
  let place = null;
  if (q.place) {
    const side = Number(q.place.side), pt = int(q.place.pt, null, -1e9, 1e9, 'place.pt'), t = int(q.place.t, null, 0, 1e15, 'place.t');
    if ((side !== 1 && side !== -1) || pt === null) throw new Error('place needs side (1 or -1) and pt');
    place = { side, pt, t };
  }
  return { levels: int(q.levels, 10, 1, 50, 'levels'), orders: int(q.orders, 50, 1, 200, 'orders'), pt: int(q.pt, null, -1e9, 1e9, 'pt'), place };
};
