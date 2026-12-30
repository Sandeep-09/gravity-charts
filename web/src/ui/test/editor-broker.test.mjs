import test from 'node:test';
import assert from 'node:assert/strict';
import { createBroker } from '../editor/broker.js';
import { cleanAccount, summary, tradeMarks } from '../editor/report.js';
const b = (o, h, l, c, i = 0) => ({ t: i * 60000, o, h, l, c });
/** Play bars; `plan` maps a bar number to what the strategy does after seeing it. */
function play(bars, plan, opts = {}) { const k = createBroker({ equity: 1000, tick: 1, ...opts }); bars = bars.map((x, i) => ({ ...x, t: i * 60000 })); bars.forEach((x, i) => { k.bar(x, i); plan[i]?.(k.api); k.close(x, i); }); return Object.assign(k.result(), { bars }); }
const deals = r => r.fills.map(f => [f.i, f.qty, f.price, f.why]);

test('a market order fills at the next open with slippage and commission, never on the signal bar', () => {
  // buy 2 at 103 + 1 slip; sell 2 at 110 - 1 slip: 2 x (109 - 104) x 5 = 50, less 4 x 1.5 commission = 44
  const r = play([b(100, 105, 95, 104), b(103, 108, 102, 107), b(110, 111, 109, 110)], { 0: x => x.buy(2), 1: x => x.exit() }, { slippage: 1, commission: 1.5, pointValue: 5 });
  assert.deepEqual(deals(r), [[1, 2, 104, 'market'], [2, -2, 109, 'exit']]); assert.equal(r.trades[0].pnl, 44); assert.deepEqual([...r.equity], [1000, 1000 - 3 + 2 * 3 * 5, 1044]); assert.equal(r.fees, 6); assert.equal(r.open, null);
});
test('an order on the last bar stays unfilled', () => { const r = play([b(1, 2, 1, 2)], { 0: x => x.buy(1) }); assert.deepEqual(r.fills, []); assert.equal(r.waiting, 1); });
test('limits need a trade through the price, last one bar, and take a better open', () => {
  const buy = x => x.buy(1, { limit: 95 }); assert.deepEqual(deals(play([b(100, 101, 99, 100), b(100, 101, 95, 100), b(100, 101, 90, 100)], { 0: buy })), [], 'touched only, and gone afterwards');
  assert.deepEqual(deals(play([b(100, 101, 99, 100), b(100, 101, 94, 100)], { 0: buy }, { slippage: 2 })), [[1, 1, 95, 'limit']]); assert.deepEqual(deals(play([b(100, 101, 99, 100), b(92, 96, 91, 95)], { 0: buy })), [[1, 1, 92, 'limit']]);
});
test('stop orders pay slippage, and a gap fills at the open', () => {
  const buy = x => x.buy(1, { stop: 105 }); assert.deepEqual(deals(play([b(100, 101, 99, 100), b(101, 106, 100, 104)], { 0: buy }, { slippage: 1 })), [[1, 1, 106, 'stop']]); assert.deepEqual(deals(play([b(100, 101, 99, 100), b(109, 110, 108, 109)], { 0: buy }, { slippage: 1 })), [[1, 1, 110, 'stop']]);
});
test('stop loss before target when a bar reaches both; gaps give the open', () => {
  const buy = x => x.buy(1, { stopLoss: 90, takeProfit: 110 }), flat = b(100, 101, 99, 100);
  assert.deepEqual(deals(play([flat, b(100, 120, 80, 100)], { 0: buy })), [[1, 1, 100, 'market'], [1, -1, 90, 'stop loss']]); assert.deepEqual(deals(play([flat, flat, b(85, 86, 80, 82)], { 0: buy }))[1], [2, -1, 85, 'stop loss']);
  assert.deepEqual(deals(play([flat, flat, b(100, 112, 99, 111)], { 0: buy }))[1], [2, -1, 110, 'target']); assert.equal(play([flat, flat, b(100, 110, 99, 105)], { 0: buy }).fills.length, 1, 'the target was only touched');
  assert.deepEqual(deals(play([flat, b(104, 120, 98, 119)], { 0: x => x.buy(1, { limit: 102, stopLoss: 97, takeProfit: 110 }) })), [[1, 1, 102, 'limit']], 'the high may have come before the entry');
  assert.deepEqual(deals(play([flat, flat, b(100, 112, 99, 111)], { 0: x => x.sell(1, { stopLoss: 110 }) }, { slippage: 1 })), [[1, -1, 99, 'market'], [2, 1, 111, 'stop loss']]);
});
test('adding averages the entry, reversing closes and opens, parts share the commission', () => {
  const r = play([b(10, 10, 10, 10), b(10, 10, 10, 10), b(20, 20, 20, 20), b(30, 30, 30, 30), b(30, 30, 30, 30)], { 0: x => x.buy(1), 1: x => x.buy(1), 2: x => x.sell(3) }, { commission: 1 });
  assert.deepEqual(r.trades.map(t => [t.side, t.size, t.openPrice, t.closePrice, t.pnl]), [[1, 2, 15, 30, 30 - 2 - 2]]); assert.deepEqual([r.open.size, r.open.entry], [-1, 30]); assert.equal(r.equity.at(-1), 1000 + 30 - 5);
});
test('sizing by share of equity and by cash, in whole steps', () => {
  const bars = [b(30, 30, 30, 30), b(30, 30, 30, 30)], size = s => play(bars, { 0: x => x.buy() }, { sizing: s }).fills[0]?.qty;
  assert.equal(size({ type: 'percent', value: 50 }), 16); assert.equal(size({ type: 'cash', value: 100 }), 3); assert.equal(size({ type: 'fixed', value: 4 }), 4); assert.equal(size({ type: 'cash', value: 10 }), undefined); assert.equal(size({ type: 'cash', value: 100, step: .5 }), 3);
});
test('an empty account stops trading', () => { const r = play([b(100, 100, 100, 100), b(100, 100, 100, 100), b(10, 10, 10, 10), b(10, 10, 10, 10), b(10, 10, 10, 10)], { 0: x => x.buy(20), 2: x => x.buy(1), 3: x => x.buy(1) }); assert.equal(r.broke, true); assert.equal(r.fills.length, 1); });
test('results by hand, and made-up answers are cut out', () => {
  const bars = [0, 1, 2, 3].map(i => b(1, 1, 1, 1, i)), T = (pnl, i = 1) => ({ side: 1, size: 1, openT: 0, openPrice: 1, closeT: i * 60000, closePrice: 1, pnl, fees: 0, why: 'exit' });
  const a = cleanAccount({ start: 100, equity: Float64Array.of(100, 130, 91, 110), trades: [T(30), T(-39), T(19), { ...T(9), closeT: 5 }, { pnl: 'x' }], fills: [{ i: 1, t: 60000, qty: 2, price: 1, why: '<b>' }, { i: 1, t: 0, qty: 1, price: 1 }], fees: 2 }, bars), s = summary(a);
  assert.deepEqual([s.net, s.netPct, s.drop, s.dropPct, s.trades, s.won, s.lost, s.average], [10, .1, 39, .3, 3, 2, 1, 10 / 3]); assert.equal(s.profitFactor, 49 / 39); assert.deepEqual(tradeMarks(a, bars).map(m => [m.i, m.text, m.position]), [[1, '+2', 'below']]); assert.equal(a.fills[0].why, '');
  assert.equal(cleanAccount({ equity: [1] }, bars), null); assert.deepEqual([summary({ start: 5, equity: [], trades: [], fees: 0 }).winRate, summary({ start: 5, equity: [], trades: [], fees: 0 }).net], [null, 0]);
});
