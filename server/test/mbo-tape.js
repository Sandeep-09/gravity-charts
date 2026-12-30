// Hand-written recordings for the tool tests. Prices are n * 0.25, so tick 400 is 100.00; a queue is {id: size}.
import { MboStream } from '../src/mbo/stream.js';
import { mboSettings } from '../src/mbo/settings.js';

export const T0 = 1_000_000;
const level = (pt, q) => ({ price: pt / 4, size: Object.values(q).reduce((a, b) => a + b, 0), order_count_reported: Object.keys(q).length,
  orders: Object.entries(q).map(([id, quantity]) => ({ exchange_order_id: id, quantity })) });

export class Tape {
  constructor(settings = {}) {
    this.events = []; this.seq = 0; this.ms = T0; this.book = { bid: {}, ask: {} };
    this.s = new MboStream({ tick: 0.25, settings: mboSettings('NQ', settings), onEvent: (e) => this.events.push(e) });
    this.e = this.s.engine;
  }
  raw(type, data) {
    const b = Buffer.from(JSON.stringify({ event_schema: 1, session: 's1', seq: ++this.seq, received_at_ms: this.ms, type, replay: false, data }));
    this.s.line(b, 0, b.length);
    return this;
  }
  /** bid and ask: {tick: queue}. */
  start(bid, ask) { this.book = { bid: { ...bid }, ask: { ...ask } }; return this.snapshot(); }
  snapshot() {
    const book = {};
    for (const k of ['bid', 'ask']) Object.keys(this.book[k]).map(Number).sort((a, b) => (k === 'bid' ? b - a : a - b)).forEach((pt, i) => { book[`${k}:${i}`] = level(pt, this.book[k][pt]); });
    return this.raw('checkpoint', { book_known: true, book });
  }
  set(k, pt, q) {
    const gone = !Object.keys(q).length, key = `${k}@${pt / 4}`;
    if (gone) delete this.book[k][pt]; else this.book[k][pt] = q;
    return this.raw('depth_pdiff', { upsert: gone ? {} : { [key]: level(pt, q) }, deleted: gone ? [key] : [] });
  }
  /** side: 1 buyer, -1 seller is the aggressor. */
  trade(pt, size, side, oid, agg = 'X') { return this.raw('trade', { source_at_ms: this.ms, price: pt / 4, volume_float: size, is_ask_tick: side > 0, exchange_order_id: oid, aggregate_exchange_order_id: agg }); }
  wait(ms) { this.ms += ms; return this.raw('metrics', {}); }
  gap() { this.seq += 5; return this.raw('metrics', {}); }
  /** Newest state of each event of a kind. */
  of(k) { return [...new Map(this.events.filter((e) => e.k === k).map((e) => [e.id, e])).values()]; }
}
