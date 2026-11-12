import test from 'node:test';
import assert from 'node:assert/strict';
import { QuoteTracker, IST_OFFSET } from '../src/dhan-protocol.js';

test('tick classification follows executed-price direction when a later quote moves through the trade', () => {
  const now = Date.parse('2026-10-23T09:00:00Z');
  const tracker = new QuoteTracker({ lotSize: 65, tick: .1, classification: 'tick' });
  const q = { rawTs: now + IST_OFFSET, price: 100, volume: 6500, bid: 99.9, ask: 100 };
  assert.equal(tracker.push(q, now), null);
  const down = tracker.push({ ...q, price: 99, volume: 6565, bid: 98.9, ask: 99 }, now);
  assert.equal(down[3], -1); assert.equal(down[2], 1);
  const flat = tracker.push({ ...q, price: 99, volume: 6630, bid: 98.9, ask: 99 }, now);
  assert.equal(flat[3], -1);
  assert.equal(tracker.push({ ...q, price: 99.1, volume: 6695 }, now)[3], 1);
});

test('quote-only updates do not replace the last recorded price used by tick classification', () => {
  const now = Date.parse('2026-10-23T09:00:00Z');
  const tracker = new QuoteTracker({ lotSize: 65, tick: .1, classification: 'tick' });
  const q = { rawTs: now + IST_OFFSET, price: 100, volume: 6500, bid: 99.9, ask: 100 };
  assert.equal(tracker.push(q, now), null);
  assert.equal(tracker.push({ ...q, price: 102 }, now), null);
  assert.equal(tracker.push({ ...q, price: 101, volume: 6565 }, now)[3], 1);
});
