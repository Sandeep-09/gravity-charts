import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, findStrategies } from '../../ui/options/strategies.js';

const quote = (bid, ask) => ({ bid, ask, last: (bid + ask) / 2 });
const rows = [80, 90, 95, 100, 105, 110, 120].map(k => { const c = Math.max(0, 100 - k) + 6 * Math.exp(-Math.abs(k - 100) / 9), p = Math.max(0, k - 100) + 6 * Math.exp(-Math.abs(k - 100) / 9); return { strike: k, call: quote(c * .98, c * 1.02), put: quote(p * .98, p * 1.02) }; });
const book = new Map(rows.map(r => [r.strike, r]));

test('a bought call spread: cost at ask less bid, limits and break-even', () => {
  const s = evaluate('x', '', [{ right: 'C', strike: 100, qty: 1 }, { right: 'C', strike: 110, qty: -1 }], book, 110, 100);
  const cost = book.get(100).call.ask - book.get(110).call.bid;
  assert.ok(Math.abs(s.cost - cost * 100) < 1e-9); assert.ok(Math.abs(s.maxLoss - cost * 100) < 1e-9); assert.ok(Math.abs(s.maxGain - (10 - cost) * 100) < 1e-9);
  assert.equal(s.breakEven.length, 1); assert.ok(Math.abs(s.breakEven[0] - 100 - cost) < 1e-9); assert.ok(Math.abs(s.profit(s.breakEven[0])) < 1e-9);
});
test('a straddle has two break-evens and no upper limit; an uncovered sale is refused', () => {
  const s = evaluate('x', '', [{ right: 'C', strike: 100, qty: 1 }, { right: 'P', strike: 100, qty: 1 }], book, 120);
  assert.equal(s.maxGain, null); assert.equal(s.breakEven.length, 2);
  assert.equal(evaluate('x', '', [{ right: 'C', strike: 100, qty: -1 }], book, 90), null);
});
test('up, down and flat give fitting positions, best first, all gaining at the target', () => {
  const names = t => findStrategies({ rows, spot: 100, target: t }).map(s => s.name);
  assert.ok(names(108).includes('Call spread, bought') && !names(108).some(n => /Put spread, bought|Long put/.test(n)));
  assert.ok(names(92).includes('Put spread, bought') && !names(92).includes('Long call'));
  assert.ok(!names(100).some(n => /Long|Straddle/.test(n)));
  for (const t of [92, 100, 108]) { const r = findStrategies({ rows, spot: 100, target: t }); assert.ok(r.length); for (const [i, s] of r.entries()) { assert.ok(s.atTarget > 0 && s.maxLoss > 0 && Number.isFinite(s.ratio)); if (i) assert.ok(r[i - 1].ratio >= s.ratio); } }
});
test('a missing side is skipped, last prices are marked, and no prices give no answer', () => {
  const half = rows.map(r => ({ ...r, call: { bid: null, ask: 0, last: 5 }, put: null })); assert.deepEqual(findStrategies({ rows: half, spot: 100, target: 108 }), []);
  const last = rows.map(r => ({ strike: r.strike, call: { last: r.call.last }, put: { last: r.put.last } })); assert.ok(findStrategies({ rows: last, spot: 100, target: 108 }).every(s => s.lastPrices));
  assert.deepEqual(findStrategies({ rows: [], spot: 100, target: 1 }), []);
});
test('a wide chain stays quick', () => {
  const wide = Array.from({ length: 400 }, (_, i) => { const k = 20000 + i * 25, c = Math.max(0, 25000 - k) + 200, p = Math.max(0, k - 25000) + 200; return { strike: k, call: quote(c, c + 2), put: quote(p, p + 2) }; });
  const t = performance.now(); findStrategies({ rows: wide, spot: 25000, target: 25000 }); findStrategies({ rows: wide, spot: 25000, target: 26500 }); assert.ok(performance.now() - t < 1500);
});
