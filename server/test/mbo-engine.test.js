import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MboStream } from '../src/mbo/stream.js';
import { mboSettings } from '../src/mbo/settings.js';
import { simulate } from './mbo-support.js';

// Prices are 100 + n * 0.25, so tick 400 is 100.00. A queue is written as {id: size}.
const level = (price, q) => ({ price, size: Object.values(q).reduce((a, b) => a + b, 0), order_count_reported: Object.keys(q).length,
  orders: Object.entries(q).map(([id, quantity]) => ({ exchange_order_id: id, quantity })) });
const T0 = 1_000_000;

/** A hand-written recording. `keyed` selects price-keyed diffs or whole-side index-keyed diffs. */
class Tape {
  constructor({ keyed = true, settings = {}, columns = null } = {}) {
    this.events = []; this.seq = 0; this.ms = T0; this.keyed = keyed; this.session = 's1';
    this.book = { bid: new Map(), ask: new Map() };
    this.s = new MboStream({ tick: 0.25, settings: mboSettings('NQ', settings), onEvent: (e) => this.events.push(e), onColumn: columns && ((c) => columns.push(c)) });
    this.e = this.s.engine;
  }
  raw(type, data, { ms = this.ms, seq = ++this.seq } = {}) {
    const b = Buffer.from(JSON.stringify({ event_schema: 1, session: this.session, seq, received_at_ms: ms, type, replay: false, data }));
    this.s.line(b, 0, b.length);
    return this;
  }
  indexed() {
    const out = {};
    for (const k of ['bid', 'ask']) [...this.book[k]].sort((a, b) => (k === 'bid' ? b[0] - a[0] : a[0] - b[0])).forEach(([p, q], i) => { out[`${k}:${i}`] = level(p, q); });
    return out;
  }
  start(bid, ask) {
    this.book = { bid: new Map(bid), ask: new Map(ask) };
    return this.raw('checkpoint', { book_known: true, book: this.indexed() });
  }
  snapshot() { return this.raw('checkpoint', { book_known: true, book: this.indexed() }); }
  /** Set the queue at one price; {} removes it. */
  set(k, price, q, o) {
    const before = this.book[k].size, empty = !Object.keys(q).length;
    if (empty) this.book[k].delete(price); else this.book[k].set(price, q);
    if (this.keyed) return this.raw('depth_pdiff', { upsert: empty ? {} : { [`${k}@${price}`]: level(price, q) }, deleted: empty ? [`${k}@${price}`] : [] }, o);
    const all = this.indexed(), upsert = Object.fromEntries(Object.entries(all).filter(([key]) => key.startsWith(k))), deleted = [];
    for (let i = this.book[k].size; i < before; i++) deleted.push(`${k}:${i}`);
    return this.raw('depth_diff', { upsert, deleted }, o);
  }
  trade(price, size, side, oid, agg, o = {}) {
    return this.raw('trade', { source_at_ms: o.ts ?? this.ms, price, volume_float: size, is_ask_tick: side > 0, exchange_order_id: oid, aggregate_exchange_order_id: agg }, o);
  }
  wait(ms) { this.ms += ms; return this.raw('metrics', {}); }
  of(k) { return [...new Map(this.events.filter((e) => e.k === k).map((e) => [e.id, e])).values()]; }
  flow(k, price) { return this.e.flow.rows()[k === 'bid' ? 'b' : 'a'].find((r) => r[0] === price * 4)?.slice(1) || null; }
}
const both = (name, fn) => { for (const keyed of [true, false]) test(`${name} (${keyed ? 'price' : 'index'}-keyed)`, () => fn(keyed)); };
const flat = (keyed, o) => new Tape({ keyed, ...o }).start([[100, { B1: 5 }], [99.75, { B2: 4 }]], [[100.25, { A1: 5 }], [100.5, { A2: 7 }], [100.75, { A3: 3 }]]);

both('order life: added, resized up and down, pulled', (keyed) => {
  const t = flat(keyed);
  t.wait(100).set('bid', 100, { B1: 5, N: 10 });
  assert.deepEqual(t.flow('bid', 100), [10, 0, 10, 0, 10, 0]);
  t.set('bid', 100, { B1: 5, N: 13 });                 // up 3
  t.set('bid', 100, { B1: 5, N: 6 });                  // down 7
  t.wait(300);
  assert.deepEqual(t.flow('bid', 100), [13, 7, 13, 7, 13, 7]);
  t.set('bid', 100, { B1: 5 }).wait(300);              // the rest is cancelled
  assert.deepEqual(t.flow('bid', 100), [13, 13, 13, 13, 13, 13]);
  assert.equal(t.of('iceberg').length, 0);
});

both('a partial fill, then a cancel: only the untraded rest counts as pulled', (keyed) => {
  const t = flat(keyed);
  t.wait(100).trade(100.25, 2, 1, 'A1', 'X').set('ask', 100.25, { A1: 3 }).wait(300);
  assert.equal(t.flow('ask', 100.25), null);
  t.set('ask', 100.25, {}).wait(300);
  assert.deepEqual(t.flow('ask', 100.25), [0, 3, 0, 3, 0, 3]);
  assert.equal(t.of('iceberg').length, 0);
});

both('the book may show a fill before its trade prints', (keyed) => {
  const t = flat(keyed);
  t.wait(100).set('ask', 100.25, {}).wait(100).trade(100.25, 5, 1, 'A1', 'X').wait(400);
  assert.equal(t.flow('ask', 100.25), null);
  assert.equal(t.e.counts.filled, 1);
  assert.equal(t.of('iceberg').length, 0);
});

test('a print later than the wait is a late trade, not an iceberg', () => {
  const t = flat(true);
  t.wait(100).trade(100.25, 1, 1, 'A1', 'X').set('ask', 100.25, {}).wait(400).trade(100.25, 4, 1, 'A1', 'X').wait(400);
  assert.equal(t.e.counts.lateTrades, 1);
  assert.equal(t.of('iceberg').length, 0);
});

test('sliding windows forget after 1, 5 and 30 seconds and leave no residue', () => {
  const t = flat(true);
  t.wait(100).set('bid', 99.75, { B2: 4, N: 0.3 });
  t.wait(1000); assert.deepEqual(t.flow('bid', 99.75), [0, 0, 0.3, 0, 0.3, 0]);
  t.wait(4000); assert.deepEqual(t.flow('bid', 99.75), [0, 0, 0, 0, 0.3, 0]);
  for (let i = 0; i < 5; i++) t.wait(5000);
  assert.equal(t.flow('bid', 99.75), null);
  assert.equal(t.e.flow.cells.size, 0);
});

test('an order moved to another price is pulled there, added here, and keeps its age', () => {
  const t = flat(true);
  t.wait(100).set('bid', 100, { B1: 5, N: 6 }).wait(1000);
  t.set('bid', 99.75, { B2: 4, N: 6 }).set('bid', 100, { B1: 5 }).wait(300);
  assert.deepEqual(t.flow('bid', 100), [0, 6, 6, 6, 6, 6]);
  assert.deepEqual(t.flow('bid', 99.75), [6, 0, 6, 0, 6, 0]);
  assert.equal(t.e.queue(true, 399)[1].age, 1300);
});

// ---------------- icebergs ----------------
both('confirmed iceberg: one ID trades more than it showed, seen refilling in the book', (keyed) => {
  const t = flat(keyed);
  t.wait(100).trade(100.25, 3, 1, 'A1', 'X').set('ask', 100.25, { A1: 2 });
  t.wait(50).trade(100.25, 2, 1, 'A1', 'Y').set('ask', 100.25, { A1: 5 }).wait(300);
  assert.equal(t.of('iceberg').length, 0, 'five shown, five traded: not proof yet');
  t.trade(100.25, 1, 1, 'A1', 'Z').set('ask', 100.25, { A1: 4 }).wait(300);
  const [i] = t.of('iceberg');
  assert.deepEqual({ ...i, id: 0 }, { k: 'iceberg', id: 0, t: T0 + 100, t2: T0 + 450, side: -1, pt: 401, status: 'confirmed', refills: 1, shown: 5, size: 6, hidden: 5, conf: 0.75, active: true, oid: 'A1' });
  assert.equal(t.flow('ask', 100.25), null, 'a refill is not stacking');
  t.trade(100.25, 4, 1, 'A1', 'Z').set('ask', 100.25, {}).wait(300).wait(3000);
  const [end] = t.of('iceberg');
  assert.equal(end.active, false); assert.equal(end.size, 10); assert.equal(end.hidden, 5);
});

test('confirmed iceberg inside one burst, before any book update', () => {
  const t = flat(true);
  t.wait(100);
  for (let i = 0; i < 4; i++) t.trade(100.25, 5, 1, 'A1', 'X');
  t.set('ask', 100.25, {}).wait(300);
  const [i] = t.of('iceberg');
  assert.deepEqual([i.refills, i.shown, i.size, i.hidden], [3, 5, 20, 15]);
});

test('a filled order whose ID comes back is a refill; a cancelled one that comes back is not', () => {
  const t = flat(true);
  t.wait(100).trade(100.25, 5, 1, 'A1', 'X').set('ask', 100.25, {}).wait(100).set('ask', 100.25, { A1: 5 });
  t.trade(100.25, 5, 1, 'A1', 'Y').set('ask', 100.25, {}).wait(300);
  assert.deepEqual([t.of('iceberg')[0].refills, t.of('iceberg')[0].hidden], [1, 5]);
  const u = flat(true);
  u.wait(100).set('ask', 100.25, {}).wait(300).set('ask', 100.25, { A1: 5 }).trade(100.25, 5, 1, 'A1', 'X').set('ask', 100.25, {}).wait(300);
  assert.equal(u.of('iceberg').length, 0);
});

test('an order openly made larger is not an iceberg, even when the increase shows up late', () => {
  const t = flat(true);
  t.wait(100).trade(100.25, 3, 1, 'A1', 'X').set('ask', 100.25, { A1: 2 }).set('ask', 100.25, { A1: 9 });
  t.trade(100.25, 9, 1, 'A1', 'Y').set('ask', 100.25, {}).wait(300);
  assert.equal(t.of('iceberg').length, 0);
  const u = flat(true);                                // raised 5 -> 20, eaten for 8, and only then shown
  u.wait(100).trade(100.25, 8, 1, 'A1', 'X').set('ask', 100.25, { A1: 20 }).set('ask', 100.25, { A1: 12 }).wait(300);
  assert.equal(u.of('iceberg').length, 0);
});

test('likely iceberg: same-size orders replace each other at one price', () => {
  const t = flat(true);
  t.wait(100).set('bid', 100, { B1: 5, R0: 4 });
  for (let i = 0; i < 4; i++) {
    t.wait(50).trade(100, 4, -1, `R${i}`, `X${i}`).set('bid', 100, { B1: 5 }).wait(50);
    if (i < 3) t.set('bid', 100, { B1: 5, [`R${i + 1}`]: 4 });
  }
  const [i, ...more] = t.of('iceberg');
  assert.equal(more.length, 0);
  assert.deepEqual([i.status, i.side, i.pt, i.refills, i.shown, i.size, i.hidden, i.oid], ['likely', 1, 400, 3, 4, 16, 12, null]);
  assert.ok(i.conf > 0.6 && i.conf <= 0.85);
  const slow = flat(true);
  slow.wait(100).set('bid', 100, { R0: 4 });
  for (let n = 0; n < 4; n++) slow.wait(50).trade(100, 4, -1, `R${n}`, 'X').set('bid', 100, {}).wait(500).set('bid', 100, { [`R${n + 1}`]: 4 });
  assert.equal(slow.of('iceberg').length, 0, 'half a second between orders is not a refill');
});

// ---------------- aggressor orders ----------------
test('sweep and joined order: one aggressor ID across three prices', () => {
  const t = flat(true);
  t.wait(100).trade(100.25, 5, 1, 'A1', 'X').trade(100.5, 7, 1, 'A2', 'X').trade(100.75, 2, 1, 'A3', 'X').wait(1000);
  const [s] = t.of('sweep'), [o] = t.of('order');
  assert.deepEqual([s.side, s.pt, s.pt2, s.prices, s.size, s.fills, s.agg], [1, 401, 403, 3, 14, 3, 'X']);
  assert.deepEqual([o.size, o.iceberg, o.ordinary, o.hidden, o.vwapPt], [14, 0, 14, 0, 401.7857]);
});

test('a reused aggressor ID starts a new order; two prices are not a sweep', () => {
  const t = flat(true);
  t.wait(100).trade(100.25, 5, 1, 'A1', 'X').trade(100.5, 5, 1, 'A2', 'X').wait(5000).trade(100.75, 3, 1, 'A3', 'X').wait(1000);
  assert.equal(t.of('sweep').length, 0);
  assert.deepEqual(t.of('order').map((o) => [o.size, o.fills]), [[10, 2]]);
  const u = flat(true);                                // same ID, other side
  u.wait(100).trade(100.25, 5, 1, 'A1', 'X').trade(100, 5, -1, 'B1', 'X').wait(1000);
  assert.deepEqual(u.of('order').map((o) => [o.side, o.size]).sort(), [[-1, 5], [1, 5]]);
});

test('joined order splits iceberg fills from ordinary ones', () => {
  const t = new Tape().start([[100, { B: 1 }]], [[100.25, { ICE: 2, ORD: 6 }]]);
  t.wait(100).trade(100.25, 2, 1, 'ICE', 'X').trade(100.25, 6, 1, 'ORD', 'X').trade(100.25, 2, 1, 'ICE', 'X').trade(100.25, 2, 1, 'ICE', 'X').wait(1000);
  const [o] = t.of('order');
  assert.deepEqual([o.size, o.iceberg, o.ordinary, o.hidden], [12, 6, 6, 4]);
});

test('fills without an aggressor ID are never joined', () => {
  const t = flat(true);
  t.wait(100).trade(100.25, 5, 1, 'A1', null).trade(100.5, 7, 1, 'A2', '0').trade(100.75, 3, 1, 'A3', null).wait(1000);
  assert.equal(t.of('sweep').length + t.of('order').length, 0);
  assert.equal(t.e.counts.noAggressor, 3);
});

// ---------------- continuity ----------------
both('duplicate and late lines change nothing', (keyed) => {
  const t = flat(keyed);
  t.wait(100).trade(100.25, 5, 1, 'A1', 'X');
  for (let i = 0; i < 5; i++) t.trade(100.25, 5, 1, 'A1', 'X', { seq: t.seq });
  t.set('ask', 100.25, {}).raw('trade', { source_at_ms: t.ms, price: 100.25, volume_float: 9, is_ask_tick: true, exchange_order_id: 'A1', aggregate_exchange_order_id: 'X' }, { seq: 1 });
  t.wait(1000);
  assert.equal(t.s.stats.duplicates, 6);
  assert.equal(t.of('iceberg').length, 0);
  assert.equal(t.of('order')[0].size, 5);
  assert.equal(t.of('reset').length, 1);
});

both('a missing line clears ages and says so; the late line is ignored; the next snapshot restores the book', (keyed) => {
  const t = flat(keyed);
  t.wait(100).set('bid', 100, { B1: 5, N: 6 }).wait(1000);
  assert.equal(t.e.queue(true, 400)[1].age, 1000);
  const late = t.seq + 1;
  t.seq++; t.wait(100);                                // one number is skipped
  assert.deepEqual(t.of('reset').map((r) => r.reason), ['start', 'gap']);
  assert.equal(t.e.known, false);
  assert.deepEqual(t.e.flow.rows(), { b: [], a: [] });
  t.raw('metrics', {}, { seq: late });
  assert.equal(t.s.stats.duplicates, 1);
  t.wait(100).snapshot();
  assert.equal(t.e.known, true);
  assert.deepEqual(t.e.queue(true, 400).map((o) => [o.oid, o.size, o.age]), [['B1', 5, null], ['N', 6, null]]);
  assert.equal(t.e.flow.cells.size, 0, 'a snapshot is not stacking');
  assert.equal(t.of('reset').length, 2);
});

both('a routine snapshot that agrees keeps ages and evidence; one that differs clears them', (keyed) => {
  const t = flat(keyed);
  t.wait(100).set('bid', 100, { B1: 5, N: 6 }).trade(100.25, 5, 1, 'A1', 'X').trade(100.25, 2, 1, 'A1', 'X').wait(1000);
  t.snapshot();
  assert.equal(t.s.stats.routineCheckpoints, 1);
  assert.equal(t.e.queue(true, 400)[1].age, 1000);
  assert.equal(t.e.icebergs(), 1);
  t.set('bid', 100, { B1: 5, N: 6, M: 1 });            // still follows changes after it
  assert.equal(t.e.queue(true, 400).length, 3);
  t.book.bid.set(100, { B1: 5, N: 2, M: 1 }); t.snapshot();
  assert.deepEqual(t.of('reset').map((r) => r.reason), ['start', 'snapshot']);
  assert.equal(t.e.queue(true, 400)[1].age, null);
});

test('silence, a new session and a broken line are gaps too', () => {
  const t = flat(true);
  t.wait(16000);
  assert.equal(t.of('reset').at(-1).reason, 'gap');
  t.snapshot(); t.session = 's2'; t.seq = 0; t.wait(10);
  assert.equal(t.of('reset').at(-1).reason, 'reconnect');
  t.wait(5).snapshot(); assert.equal(t.e.known, true);
  t.seq++;
  const bad = Buffer.from(`{"seq":${t.seq},"session":"s2","received_at_ms":${t.ms + 1},"type":"trade","data":{oops`);
  t.s.line(bad, 0, bad.length);
  assert.equal(t.s.stats.malformed, 1);
  assert.equal(t.e.known, false);
});

test('a recorder that skips numbers by design does not reset for ever', () => {
  const t = flat(true);
  for (let i = 0; i < 200; i++) { t.seq++; t.wait(10); }
  assert.equal(t.s.ignoreSeqGaps, true);
  assert.ok(t.s.stats.gaps <= 51);
});

test('a crossed snapshot is refused until a sound one arrives; empty books are fine', () => {
  const t = new Tape().start([[100.5, { B: 1 }]], [[100.25, { A: 1 }]]);
  assert.equal(t.e.known, false);
  assert.equal(t.of('reset')[0].reason, 'crossed-snapshot');
  t.wait(10).start([], []);
  assert.equal(t.e.known, true);
  assert.deepEqual(t.e.touch(), { b: null, a: null });
  t.wait(10).set('bid', 100, { B1: 3 });
  assert.deepEqual(t.flow('bid', 100), [3, 0, 3, 0, 3, 0]);
  t.set('bid', 100, {}).wait(300);
  assert.deepEqual(t.e.flow.rows().b, [[400, 3, 3, 3, 3, 3, 3]]);
});

test('a partly listed queue does not prove that an order left', () => {
  const t = flat(true);
  const lv = level(100, { B1: 5 }); lv.order_count_reported = 2; lv.size = 9;
  t.wait(100).set('bid', 100, { B1: 5, N: 4 }).raw('depth_pdiff', { upsert: { 'bid@100': lv }, deleted: [] }).wait(400);
  assert.deepEqual(t.flow('bid', 100), [4, 0, 4, 0, 4, 0]);
  assert.equal(t.s.stats.partialQueues, 1);
});

test('large orders leave life events; dropped updates lower the confidence', () => {
  const t = flat(true);
  t.wait(100).set('bid', 100, { B1: 5, BIG: 30 }).wait(100).set('bid', 100, { B1: 5 }).wait(300);
  assert.deepEqual(t.of('life').map((e) => [e.what, e.size, e.age]), [['added', 30, 0], ['pulled', 30, 400]]);
  t.e.lossy = true;
  t.trade(100.25, 5, 1, 'A1', 'X').trade(100.25, 5, 1, 'A1', 'X').wait(300);
  assert.equal(t.of('iceberg')[0].conf, 0.45);
});

test('memory: the farthest prices go first and the near book stays exact', () => {
  const t = new Tape({ settings: { maxOrders: 100 } });
  const bid = Array.from({ length: 60 }, (_, i) => [100 - i * 0.25, { [`b${i}`]: 1, [`c${i}`]: 1 }]);
  t.start(bid, [[100.25, { A: 1 }]]);
  assert.ok(t.e.orders.size <= 100, String(t.e.orders.size));
  assert.ok(t.e.counts.evicted > 0);
  assert.equal(t.e.queue(true, 400).length, 2);
  t.wait(10).set('bid', 85.25, { z: 1 });              // beyond the limit
  assert.equal(t.e.queue(true, 341).length, 0);
  t.snapshot(); assert.equal(t.of('reset').length, 1, 'prices dropped on purpose are not a mismatch');
});

test('memory: a flood of changes keeps the ring at its limit', () => {
  const t = flat(true, { settings: { flowMaxEntries: 1024 } });
  t.ms += 100;
  for (let i = 1; i <= 3000; i++) t.set('bid', 99.75, { B2: 4 + i });
  assert.equal(t.e.flow.cap, 1024);
  assert.equal(t.e.flow.overflow, 3000 - 1024);
  assert.equal(t.flow('bid', 99.75)[0], 1024);
});

test('saved columns hold ten seconds of size added and pulled', () => {
  const columns = [], t = flat(true, { columns });
  t.wait(100).set('bid', 100, { B1: 5, N: 6 }).wait(100).set('bid', 100, { B1: 5 });
  for (let i = 0; i < 3; i++) t.wait(5000);
  assert.deepEqual(columns[0], { t: T0, b: [[400, 6, 6]], a: [] });
});

// ---------------- against a simulated market with known answers ----------------
test('simulated market: queues, icebergs and size totals agree with the truth', () => {
  for (const keyed of [true, false]) for (const lag of [false, true]) for (let seed = 1; seed <= 6; seed++) {
    const label = `keyed=${keyed} lag=${lag} seed=${seed}`;
    const { lines, truth } = simulate({ seed, keyed, lag, steps: 1500 });
    const events = new Map(); let add = 0, pull = 0;
    const s = new MboStream({ tick: 0.25, settings: mboSettings('NQ', { flowTicks: 1e6 }), onEvent: (e) => events.set(e.id, e),
      onColumn: (c) => { for (const r of [...c.b, ...c.a]) { add += r[1]; pull += r[2]; } } });
    for (const l of lines) s.line(l, 0, l.length);
    s.engine.flow.flush();
    assert.equal(s.engine.counts.resets, 1, label);     // every later snapshot agreed
    for (const [k, bid] of [['bid', true], ['ask', false]]) for (const [pt, q] of truth.queues[k]) {
      assert.deepEqual(s.engine.queue(bid, pt).map((o) => [o.oid, s.engine.orders.get(o.oid).book]), q.map((o) => [o.id, o.size]), label);
    }
    const found = new Set([...events.values()].filter((e) => e.status === 'confirmed').map((e) => e.oid));
    for (const id of found) assert.ok(truth.icebergs.has(id), `${label}: ${id} is not an iceberg`);
    assert.ok(found.size >= truth.icebergs.size * 0.9, `${label}: found ${found.size} of ${truth.icebergs.size}`);
    // When the book shows an iceberg's fill and refill before the print, nothing visible changed, so a few sizes stay ambiguous.
    const slack = lag ? 0.05 : 0.02;
    assert.ok(Math.abs(add - truth.add) <= truth.add * slack, `${label}: added ${add}, truth ${truth.add}`);
    assert.ok(Math.abs(pull - truth.pull) <= truth.pull * slack, `${label}: pulled ${pull}, truth ${truth.pull}`);
  }
});
