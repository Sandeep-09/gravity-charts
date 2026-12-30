import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.location ??= { protocol: 'http:', host: 'fixture' };
globalThis.WebSocket = class { close() {} send() {} };
globalThis.fetch = async () => Response.json([]);
for (const name of ['setTimeout', 'setInterval']) { const start = globalThis[name]; globalThis[name] = (...a) => start(...a).unref(); }
const { slots, volumeSteps, nearDepth, depthOf, pulse, SLOT, SLOTS } = await import('../stats.js');
const NOW = Date.UTC(2026, 9, 6, 12, 10), MIN = 60000;

test('24 hours are 48 half hours that end with the current one', () => {
  const s = slots(NOW); assert.equal(s.length, SLOTS); assert.equal(s.at(-1), Date.UTC(2026, 9, 6, 12)); assert.equal(s[0], Date.UTC(2026, 9, 5, 12, 30));
});
test('volume adds up and missing periods stay empty, not zero', () => {
  const b = (t, v, bv, sv, more) => ({ t, v, bv, sv, c: 100, ...more }), at = Date.UTC(2026, 9, 6, 11, 30);
  const s = volumeSteps([b(slots(NOW)[0] - 5 * MIN, 99, 99, 0), b(at, 10, 6, 4), b(at + 25 * MIN, 5, 1, 4), b(at + 30 * MIN, 0, 0, 0), b(at + 35 * MIN, 7, 7, 0)], NOW);
  assert.deepEqual([s[46].v, s[46].buy, s[46].sell], [15, 7, 8]); assert.equal(s[47].v, 7); assert.equal(s.filter(x => x.v == null).length, 46);
  assert.equal(volumeSteps([b(at, 0, 0, 0)], NOW)[46].v, 0, 'a recorded quiet period is a real zero');
  assert.equal(volumeSteps([b(at, 3, 0, 0, { flowCoverage: 'unavailable' })], NOW)[46].split, false);
});
test('in replay a bar counts only once it has ended', () => {
  const bars = [{ t: NOW - 5 * MIN, v: 1, bv: 1, sv: 0, c: 1 }, { t: NOW - 3 * MIN, v: 50, bv: 50, sv: 0, c: 1 }, { t: NOW, v: 900, bv: 900, sv: 0, c: 1 }];
  assert.equal(volumeSteps(bars, NOW, { closed: true })[47].v, 1); assert.equal(volumeSteps(bars, NOW)[47].v, 51);
});
test('near depth counts the chosen ticks from the best price on each side', () => {
  const bids = [[98, 3], [100, 5], [99, 4]], asks = [[101, 2], [103, 9], [102, 1]]; // any order
  assert.deepEqual(nearDepth(bids, asks, 1), { bid: 5, ask: 2 }); assert.deepEqual(nearDepth(bids, asks, 2), { bid: 9, ask: 3 }); assert.equal(nearDepth(bids, [], 2), null);
  const cols = [{ t: 0, b: bids, a: asks }, { t: 1000, b: [[100, 15]], a: [[101, 4]] }, { t: 2000, b: [], a: asks }, { t: 3000, b: [[1, 999]], a: [[2, 999]] }];
  assert.deepEqual(depthOf(cols, 1, 3999), { bid: 10, ask: 3, n: 2 }); assert.equal(depthOf([], 1), null);
});
test('pulse: rate, busiest ten seconds and buy share', () => {
  const tape = [...Array.from({ length: 30 }, (_, i) => [NOW - 95000 + i * 100, 1, 1, -1]), [NOW - 30000, 1, 6, 1], [NOW - 9000, 1, 2, -1], [NOW - 1, 1, 0, 1], [NOW, 1, 500, 1]];
  assert.deepEqual(pulse(tape, NOW), { rate: .2, peak: 3, buy: 6, sell: 2, share: .75 }); assert.equal(pulse([], NOW), null); assert.equal(pulse([[NOW - 400000, 1, 1, 1]], NOW), null);
});
