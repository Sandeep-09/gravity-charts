import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Book } from '../src/book.js';
import { fastDiff, fastCheckpoint } from '../src/fastdepth.js';
import { StreamProcessor } from '../src/processor.js';

const lv = (price, size, n = 1) => ({
  is_ask: false, price, size, order_count_reported: n,
  orders: Array.from({ length: n }, (_, k) => ({ exchange_order_id: `${price}-${k}`, quantity: size / n })),
});
const env = (type, data, ms = 1000) => JSON.stringify({ event_schema: 1, session: 's', seq: 1, received_at_ms: ms, type, replay: false, data });
const START = {
  'bid:0': lv(100, 2), 'bid:1': lv(99.75, 4, 2), 'bid:2': lv(99.5, 6),
  'ask:0': lv(100.25, 3), 'ask:1': lv(100.5, 5), 'ask:2': lv(100.75, 7),
};
const book = (from = START) => { const b = new Book(0.25); b.reset(from, 1); return b; };
// Lines sit in the middle of a larger chunk, exactly as LineSplitter hands them over.
const PRE = env('depth_diff', { upsert: { 'bid:0': lv(1, 1) }, deleted: ['ask:0'] }) + '\n';
const POST = '\n' + env('depth_diff', { upsert: { 'bid:0': lv(2, 2) }, deleted: ['bid:0', 'bid:1'] }) + '\n';
function run(fn, line, b, ...rest) {
  const buf = Buffer.from(PRE + line + POST), s = Buffer.byteLength(PRE);
  return fn(buf, s, s + Buffer.byteLength(line), b, 5000, ...rest);
}
/** The fast path must leave the same book as JSON.parse + applyDiff. */
function sameAsParsed(data, line = env('depth_diff', data)) {
  const fast = book(), slow = book();
  assert.equal(run(fastDiff, line, fast, true), true);
  slow.applyDiff(JSON.parse(line).data, 5000);
  assert.deepEqual(fast.snapshot(50, true), slow.snapshot(50, true));
  return fast;
}
/** A refused line must leave the book untouched, because the caller then applies it through JSON.parse. */
function refused(line, fn = fastDiff) {
  const b = book(), before = JSON.stringify(b.snapshot(50, true)), v = b.version;
  assert.equal(run(fn, line, b, true), false, line);
  assert.equal(JSON.stringify(b.snapshot(50, true)), before);
  assert.equal(b.version, v);
}

test('diffs match the JSON.parse path: replace, append, zero-size placeholder, delete, order queues', () => {
  sameAsParsed({ upsert: { 'bid:0': lv(100, 9, 3), 'bid:3': lv(99.25, 1) }, deleted: [] });
  sameAsParsed({ upsert: { 'ask:1': { ...lv(100.5, 0), orders: [] } }, deleted: [] });
  sameAsParsed({ upsert: {}, deleted: ['bid:2', 'ask:2'] });
  const b = sameAsParsed({ upsert: { 'bid:1': lv(99.75, 8, 2) }, deleted: ['bid:2'] });
  assert.deepEqual(b.snapshot(5, true).bids[1], [399, 8, 2, [['99.75-0', 4], ['99.75-1', 4]]]);
  assert.equal(b.ts, 5000);
});

test('numbers: decimals, exponents and negative values', () => {
  const line = env('depth_diff', { upsert: { 'bid:0': lv(100, 2) }, deleted: [] });
  assert.equal(sameAsParsed(null, line.replace('"price":100,', '"price":1.0025e2,')).bestBid().pt, 401);
  assert.equal(sameAsParsed(null, line.replace('"size":2,', '"size":12.5,')).bestBid().size, 12.5);
  refused(line.replace('"price":100,', '"price":-100,'));
});

test('null, string and boolean fields around the known ones are skipped', () => {
  const level = '{"note":"a","flag":true,"none":null,"price":100,"size":3,"order_count_reported":1,"orders":[{"exchange_order_id":"z","quantity":3}]}';
  const b = sameAsParsed(null, `{"received_at_ms":1,"type":"depth_diff","data":{"upsert":{"bid:0":${level}},"deleted":[]}}`);
  assert.equal(b.bestBid().size, 3);
});

test('truncated or unexpected lines are refused without touching the book', () => {
  const line = env('depth_diff', { upsert: { 'bid:0': lv(101, 9), 'bid:1': lv(100, 9) }, deleted: ['bid:2', 'ask:2'] });
  const upsertEnd = line.indexOf(',"deleted"');
  for (let n = line.indexOf('"upsert"'); n < upsertEnd - 1; n += 3) refused(line.slice(0, n));
  refused(line.slice(0, line.indexOf('"ask:2"') + 3)); // cut inside the deleted list
  refused(line.replace('"bid:0"', '"mid:0"'));
  refused(line.replace('"bid:0"', '"bid:x"'));
  refused(line.replace('"size":9', '"size":{"v":9}'));
  refused(line.replace('"price":101,', ''));
  refused('{"type":"depth_diff","data":{}}');
});

test('a deleted list written before the upserts is never silently dropped', () => {
  const p = new StreamProcessor({ contract: 'NQZ6', tick: 0.25, heatRange: 400 });
  const feed = (line) => p.line(Buffer.from(line), 0, Buffer.byteLength(line));
  feed(env('checkpoint', { book_known: true, book: START }));
  feed(env('depth_diff', { deleted: ['bid:2'], upsert: { 'bid:0': lv(100, 9) } }));
  assert.deepEqual(p.book.snapshot(5).bids.map((r) => r.slice(0, 2)), [[400, 9], [399, 4]]);
});

test('checkpoint replaces the whole book; an unknown book is skipped', () => {
  const next = { 'bid:0': lv(200, 1), 'ask:0': lv(200.25, 2) };
  const b = new Book(0.25);
  b.reset(START, 1); b.known = false;
  assert.equal(run(fastCheckpoint, env('checkpoint', { book_known: true, book: next }), b, true), true);
  assert.equal(b.known, true);
  assert.deepEqual([b.bids.length, b.asks.length, b.bestBid().pt, b.bestAsk().pt], [1, 1, 800, 801]);
  const kept = book();
  assert.equal(run(fastCheckpoint, env('checkpoint', { book_known: false, book: next }), kept, true), 'skip');
  assert.equal(kept.bestBid().pt, 400);
  refused(env('checkpoint', { book_known: true, book: next }).slice(0, -30), fastCheckpoint);
  assert.equal(run(fastCheckpoint, env('checkpoint', { book_known: true, book: {} }), b, true), true);
  assert.equal(b.levelCount(), 0);
});

test('maxIdx keeps exactly the first rows and still applies the deletes behind skipped rows', () => {
  const b = new Book(0.25); b.maxIdx = 2;
  assert.equal(run(fastCheckpoint, env('checkpoint', { book_known: true, book: START }), b, false, 2), true);
  assert.deepEqual([b.bids.length, b.asks.length], [2, 2]);
  assert.equal(run(fastDiff, env('depth_diff', { upsert: { 'bid:0': lv(100, 8), 'bid:2': lv(99.5, 1) }, deleted: ['ask:1'] }), b, false, 2), true);
  assert.deepEqual(b.snapshot(5).bids.map((r) => r.slice(0, 2)), [[400, 8], [399, 4]]);
  assert.equal(b.asks.length, 1);
});

test('maxIdx: a skipped row without an order queue does not swallow what follows it', () => {
  const flat = { price: 99.5, size: 1, order_count_reported: 1 };
  const b = book(); b.maxIdx = 2;
  const line = env('depth_diff', { upsert: { 'bid:2': flat, 'bid:0': lv(100, 8), 'ask:2': flat }, deleted: ['ask:1'] });
  if (run(fastDiff, line, b, false, 2) === false) b.applyDiff(JSON.parse(line).data, 5000);
  assert.equal(b.bestBid().size, 8);
  assert.equal(b.asks[1], null);
});
