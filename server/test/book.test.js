import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Book } from '../src/book.js';
import { StreamProcessor } from '../src/processor.js';

const lv = (price, size, orders = null, isAsk = false) => ({
  is_ask: isAsk, price, size, order_count_reported: orders ? orders.length : (size > 0 ? 1 : 0),
  orders: orders || (size > 0 ? [{ exchange_order_id: `o${price}`, quantity: size }] : []),
});

test('checkpoint builds index-keyed sides, zero rows are placeholders', () => {
  const b = new Book(0.25);
  b.reset({
    'bid:0': lv(100, 2), 'bid:1': lv(99.75, 0), 'bid:2': lv(99.5, 5),
    'ask:0': lv(100.25, 3, null, true), 'ask:1': lv(100.5, 1, null, true),
  }, 1000);
  assert.equal(b.known, true);
  assert.deepEqual(b.snapshot(10).bids.map((x) => x.slice(0, 2)), [[400, 2], [398, 5]]);
  assert.deepEqual(b.snapshot(10).asks.map((x) => x.slice(0, 2)), [[401, 3], [402, 1]]);
  assert.equal(b.levelCount(), 4);
});

test('upsert replaces the whole level at an index; best-price move re-upserts shifted keys', () => {
  const b = new Book(0.25);
  b.reset({ 'bid:0': lv(100, 2), 'bid:1': lv(99.75, 4), 'ask:0': lv(100.25, 3, null, true) }, 1);
  // A new best bid at 100.25 is impossible while ask is 100.25, so first the ask lifts:
  b.applyDiff({ upsert: { 'ask:0': lv(100.5, 7, null, true) }, deleted: [] }, 2);
  // New best bid 100.25: every bid index shifts down by one.
  b.applyDiff({ upsert: { 'bid:0': lv(100.25, 1), 'bid:1': lv(100, 2), 'bid:2': lv(99.75, 4) }, deleted: [] }, 3);
  assert.deepEqual(b.snapshot(10).bids.map((x) => x.slice(0, 2)), [[401, 1], [400, 2], [399, 4]]);
  assert.deepEqual(b.snapshot(10).asks.map((x) => x.slice(0, 2)), [[402, 7]]);
  // Upsert replaces the level including its queue.
  b.applyDiff({ upsert: { 'bid:1': lv(100, 3, [{ exchange_order_id: 'A', quantity: 1 }, { exchange_order_id: 'B', quantity: 2 }]) } }, 4);
  const s = b.snapshot(2, true);
  assert.deepEqual(s.bids[1], [400, 3, 2, [['A', 1], ['B', 2]]]);
  assert.equal(s.ts, 4);
});

test('deleted keys remove levels; trailing holes are trimmed', () => {
  const b = new Book(0.25);
  b.reset({ 'bid:0': lv(100, 2), 'bid:1': lv(99.75, 4), 'bid:2': lv(99.5, 6) }, 1);
  b.applyDiff({ upsert: {}, deleted: ['bid:2'] }, 2);
  assert.equal(b.bids.length, 2);
  b.applyDiff({ upsert: { 'bid:1': lv(99.75, 0) }, deleted: [] }, 3);
  assert.deepEqual(b.snapshot(10).bids.map((x) => x[0]), [400]);
});

test('price view drops duplicate / out-of-order rows (stale after dropped callbacks)', () => {
  const b = new Book(0.25);
  b.reset({ 'bid:0': lv(100, 2), 'bid:1': lv(100, 9), 'bid:2': lv(100.5, 1), 'bid:3': lv(99, 3) }, 1);
  assert.deepEqual(b.levels('bid').map((r) => [r.pt, r.size]), [[400, 2], [396, 3]]);
});

test('a checkpoint fully resyncs the book', () => {
  const b = new Book(0.1);
  b.reset({ 'bid:0': lv(4000, 1), 'bid:5': lv(3999, 1), 'ask:0': lv(4000.1, 1, null, true) }, 1);
  b.reset({ 'bid:0': lv(4001, 2), 'ask:0': lv(4001.1, 2, null, true) }, 2);
  assert.deepEqual(b.snapshot(10).bids.map((x) => x.slice(0, 2)), [[40010, 2]]);
  assert.deepEqual(b.snapshot(10).asks.map((x) => x.slice(0, 2)), [[40011, 2]]);
});

test('heat column covers ±range ticks around mid', () => {
  const b = new Book(0.25);
  const book = {};
  for (let i = 0; i < 20; i++) { book[`bid:${i}`] = lv(100 - i * 0.25, i + 1); book[`ask:${i}`] = lv(100.25 + i * 0.25, i + 1, null, true); }
  b.reset(book, 1);
  const c = b.heatColumn(4); // mid = round((400+401)/2) = 401 (400.5 rounds up)
  assert.equal(c.lo, 397);
  assert.equal(c.hi, 405);
  assert.deepEqual(c.b.map((x) => x[0]), [400, 399, 398, 397]);
  assert.deepEqual(c.a.map((x) => x[0]), [401, 402, 403, 404, 405]);
});

test('StreamProcessor: sniffing, trades, diffs and 1 s columns from raw lines', () => {
  const cols = [];
  const p = new StreamProcessor({ contract: 'NQZ6', tick: 0.25, heatRange: 10, onColumn: (c) => cols.push(c) });
  const env = (seq, ms, type, data, extra = {}) => JSON.stringify({ event_schema: 1, session: 'S', seq, received_at_ms: ms, type, replay: null, ...extra, data });
  const lines = [
    env(1, 1000, 'segment_start', { segment: 1 }),
    env(2, 1000, 'checkpoint', { reason: 'segment_start', book_known: true, book: { 'bid:0': lv(100, 2), 'ask:0': lv(100.25, 3, null, true) } }),
    env(3, 1200, 'instrument_property', { name: 'bidPrice' }),
    env(4, 1500, 'trade', { source_at_ms: 1450, price: 100.25, volume_float: 2, is_ask_tick: true, aggregate_exchange_order_id: '77', exchange_order_id: '5' }, { replay: false }),
    env(5, 2100, 'depth_diff', { upsert: { 'ask:0': lv(100.25, 1, null, true) }, deleted: [] }),
    '{"seq":9,"received_at_ms":2200,"type":"trade","data":{oops',
    env(6, 4300, 'metrics', {}),
    env(7, 4400, 'segment_end', { next_segment: 2 }),
  ];
  const buf = Buffer.from(lines.join('\n') + '\n');
  let s = 0;
  for (;;) { const nl = buf.indexOf(10, s); if (nl < 0) break; p.line(buf, s, nl); s = nl + 1; }
  assert.deepEqual(p.drainTrades(), [[1450, 100.25, 2, 1, '77', '5', 'S', 4]]);
  assert.equal(p.segEnded, true);
  assert.equal(p.counts.malformed, 1);
  // second 1 (state at end of it: ask 3), seconds 2 and 3 (ask 1)
  assert.deepEqual(cols.map((c) => c.t), [1000, 2000, 3000]);
  assert.deepEqual(cols[0].a, [[401, 3]]);
  assert.deepEqual(cols[1].a, [[401, 1]]);
});

test('initial depth_checkpoint initializes the book before the periodic checkpoint', () => {
  for (const fast of [true, false]) {
    const proc = new StreamProcessor({ contract: 'NQZ6', tick: .25, heatRange: 4, fast });
    const line = Buffer.from(JSON.stringify({ event_schema:1, session:'initial', seq:1,
      received_at_ms:1000, type:'depth_checkpoint', replay:false,
      data:{ reason:'initial', book:{ 'bid:0':lv(100,2), 'ask:0':lv(100.25,3,null,true) } } }));
    proc.line(line,0,line.length);
    assert.equal(proc.book.known,true,'initial SDK book was ignored');
    assert.deepEqual(proc.book.snapshot(1).bids[0].slice(0,2),[400,2]);
  }
});

test('price-keyed diffs (probe 1.4 depth_pdiff) insert, replace and delete by price', () => {
  const b = new Book(0.25);
  const lv = (price, size, ask = false) => ({ is_ask: ask, price, size, order_count_reported: 1, orders: [{ exchange_order_id: String(price), quantity: size }] });
  b.reset({ 'bid:0': lv(100, 5), 'bid:1': null, 'bid:2': lv(99.5, 2), 'ask:0': lv(100.25, 4, true) }, 1);
  b.applyPriceDiff({ upsert: { 'bid@100.25': lv(100.25, 1), 'bid@99.75': lv(99.75, 3), 'ask@100.5': lv(100.5, 6, true) }, deleted: ['ask@100.25'] }, 2);
  assert.deepEqual(b.levels('bid').map((r) => [r.pt, r.size]), [[401, 1], [400, 5], [399, 3], [398, 2]]);
  assert.deepEqual(b.levels('ask').map((r) => [r.pt, r.size]), [[402, 6]]);
  b.applyPriceDiff({ upsert: { 'bid@100.0': lv(100, 0), 'bid@99.5': lv(99.5, 7) }, deleted: [] }, 3);
  assert.deepEqual(b.levels('bid').map((r) => [r.pt, r.size]), [[401, 1], [399, 3], [398, 7]]);
  assert.equal(b.bestBid().pt, 401);
  b.reset({ 'bid:0': lv(90, 1) }, 4); // a checkpoint returns to index mode
  assert.equal(b.priceMode, false);
  assert.deepEqual(b.levels('bid').map((r) => r.pt), [360]);
});
