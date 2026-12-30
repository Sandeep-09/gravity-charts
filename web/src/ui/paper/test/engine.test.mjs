import test from 'node:test';
import assert from 'node:assert/strict';
import { PaperEngine, dayEnd, defaultState, normalizeState, sizeFromRisk } from '../engine.js';

const NQ = { symbol: 'NQZ6', tick: 0.25, pointValue: 20, decimals: 2, kind: 'FUT', currency: 'USD', queue: true };
const START = Date.UTC(2026, 10, 4, 15, 0);
function make({ settings = {}, meta = NQ, root = 'NQ' } = {}) {
  const clock = { t: START };
  const e = new PaperEngine(null, { now: () => clock.t });
  e.setInstrument(root, meta);
  e.setSettings({ slippageTicks: 0, fees: { USD: { perUnit: 0 }, INR: { percent: 0 } }, ...settings });
  const trade = (price, size = 1, side = 1) => e.onTrade(root, { ts: ++clock.t, price, size, side });
  const book = (bids, asks) => e.onBook(root, { ts: ++clock.t, bids, asks });
  const place = req => { const r = e.place({ root, type: 'market', qty: 1, ...req }); assert.equal(r.ok, true, r.reason); return r.orders[0]; };
  return { e, clock, trade, book, place };
}

test('a market order waits for the next update, then pays slippage and fees', () => {
  const { e, trade, place } = make({ settings: { slippageTicks: 1, fees: { USD: { perUnit: 2.25 } } } });
  trade(20000);
  const o = place({ side: 'buy', qty: 2 });
  assert.equal(o.status, 'working');
  trade(20001);
  assert.equal(o.avgFill, 20001.25);
  assert.equal(e.account('USD').cash, 100000 - 4.5);
  trade(20011.25);
  assert.equal(e.summary('USD').open, 400);            // 10 points x 2 x $20
});

test('a market order walks the visible book', () => {
  const { book, place } = make();
  book([[99.75, 5]], [[100, 1], [100.25, 3]]);
  const o = place({ side: 'buy', qty: 3 });
  book([[99.75, 5]], [[100, 1], [100.25, 3]]);
  assert.equal(o.avgFill, +((100 + 2 * 100.25) / 3).toFixed(8));
});

test('an old book is not used to price a fill', () => {
  const { clock, trade, book, place } = make();
  book([[99, 5]], [[100, 5]]);
  clock.t += 6000; trade(105);
  const o = place({ side: 'buy' });
  trade(106);
  assert.equal(o.avgFill, 106);
});

test('a touch never fills a limit order without order-by-order data; a trade through it does', () => {
  const { trade, place } = make({ meta: { ...NQ, queue: false } });
  trade(100);
  const o = place({ side: 'buy', type: 'limit', limit: 99 });
  trade(99, 5000, -1); trade(99, 5000, -1);
  assert.equal(o.status, 'working');
  trade(98.75, 1, -1);
  assert.equal(o.status, 'filled'); assert.equal(o.avgFill, 99);
});

test('with order-by-order data the volume ahead must trade first, and the fill can be partial', () => {
  const { trade, book, place } = make();
  trade(100); book([[99, 10]], [[100, 5]]);
  const o = place({ side: 'buy', type: 'limit', limit: 99, qty: 3 });
  book([[99, 10]], [[100, 5]]);
  assert.equal(o.ahead, 10);
  trade(99, 6, -1); assert.equal(o.ahead, 4);
  trade(99, 50, 1); assert.equal(o.ahead, 4, 'buyers do not consume a bid');
  trade(99, 5, -1); assert.equal(o.filled, 1);
  trade(99, 9, -1); assert.equal(o.status, 'filled'); assert.equal(o.avgFill, 99);
});

test('the queue follows cancels, and a trade already in the book is not counted twice', () => {
  const { e, clock, trade, book, place } = make();
  trade(100); book([[99, 10]], [[100, 5]]);
  const o = place({ side: 'buy', type: 'limit', limit: 99 });
  book([[99, 10]], [[100, 5]]);
  const seen = clock.t + 1;
  book([[99, 4]], [[100, 5]]); assert.equal(o.ahead, 4);
  e.onTrade('NQ', { ts: seen, price: 99, size: 6, side: -1 });
  assert.equal(o.ahead, 4); assert.equal(o.status, 'working');
});

test('two of our own orders do not fill from the same contracts', () => {
  const { trade, book, place } = make();
  trade(100); book([[99, 2]], [[100, 5]]);
  const a = place({ side: 'buy', type: 'limit', limit: 99 }), b = place({ side: 'buy', type: 'limit', limit: 99 });
  book([[99, 2]], [[100, 5]]);
  trade(99, 3, -1);
  assert.deepEqual([a.filled, b.filled], [1, 0]);
});

test('a price below the visible book has an unknown queue and needs a trade through', () => {
  const { trade, book, place } = make();
  trade(100); book([[99.75, 2]], [[100, 5]]);
  const o = place({ side: 'buy', type: 'limit', limit: 95 });
  book([[99.75, 2]], [[100, 5]]);
  assert.equal(o.ahead, null);
  trade(95, 500, -1); assert.equal(o.status, 'working');
});

test('stop and take orders: trigger, gap and limit part', () => {
  const { e, trade, place } = make();
  trade(100);
  assert.equal(e.check({ root: 'NQ', side: 'buy', type: 'stop', stop: 99, qty: 1 }).ok, false);
  assert.equal(e.check({ root: 'NQ', side: 'buy', type: 'take', stop: 101, qty: 1 }).ok, false);
  const stop = place({ side: 'sell', type: 'stop', stop: 98 }); trade(98.25); assert.equal(stop.status, 'working');
  trade(96); assert.equal(stop.avgFill, 96, 'a gap fills at the worse price');
  const take = place({ side: 'sell', type: 'take', stop: 97 }); trade(97.5); assert.equal(take.avgFill, 97.5);
  const sl = place({ side: 'buy', type: 'stop-limit', stop: 99, limit: 99.25 }); trade(100);
  assert.ok(sl.triggeredAt); assert.equal(sl.status, 'working');
  trade(99); assert.equal(sl.avgFill, 99.25);
  const tl = place({ side: 'buy', type: 'take-limit', stop: 98, limit: 97 }); trade(98); assert.equal(tl.status, 'working');
  trade(96.75); assert.equal(tl.avgFill, 97);
});

test('IOC and FOK never rest', () => {
  const { trade, book, place } = make();
  trade(100); book([[99.75, 5]], [[100, 2]]);
  const ioc = place({ side: 'buy', type: 'limit', limit: 100, qty: 3, tif: 'IOC' }), fok = place({ side: 'buy', type: 'limit', limit: 100, qty: 3, tif: 'FOK' });
  book([[99.75, 5]], [[100, 2]]);
  assert.deepEqual([ioc.filled, ioc.status, fok.filled, fok.status], [2, 'cancelled', 0, 'cancelled']);
});

test('stop and target share the filled size, and one ends the other', () => {
  const { e, trade, place } = make();
  trade(100);
  place({ side: 'buy', qty: 2, target: 110, stopLoss: 95 }); trade(100);
  assert.deepEqual(e.working().map(o => [o.role, o.qty, o.reduceOnly]), [['target', 2, true], ['stop', 2, true]]);
  trade(94);
  assert.equal(e.position('NQ'), null); assert.equal(e.working().length, 0);
  assert.equal(e.account('USD').realized, -240);       // -6 x 2 x 20
});

test('a partly filled target shrinks its stop', () => {
  const { e, trade, book, place } = make();
  trade(100); place({ side: 'buy', qty: 3, target: 101, stopLoss: 95 }); trade(100);
  book([[100, 5]], [[101, 4]]);
  trade(101, 5, 1);
  assert.deepEqual(e.working().map(o => [o.role, o.qty - o.filled]), [['target', 2], ['stop', 2]]);
});

test('reduce only cannot open or turn a position', () => {
  const { e, trade, place } = make();
  trade(100);
  assert.match(e.check({ root: 'NQ', side: 'sell', type: 'market', qty: 1, reduceOnly: true }).reason, /no position/);
  place({ side: 'buy', qty: 2 }); trade(100);
  place({ side: 'sell', qty: 5, reduceOnly: true }); trade(100);
  assert.equal(e.position('NQ'), null);
});

test('scale orders split the size evenly', () => {
  const { e, trade } = make();
  trade(100);
  const r = e.place({ root: 'NQ', side: 'buy', type: 'scale', qty: 5, scale: { from: 99, to: 97, count: 3 } });
  assert.deepEqual(r.orders.map(o => [o.limit, o.qty]), [[99, 2], [98, 2], [97, 1]]);
});

test('results: win rate, profit factor and drawdown after fees', () => {
  const { e, trade, place } = make({ settings: { fees: { USD: { perUnit: 1 } } } });
  const trip = (a, b) => { trade(a); place({ side: 'buy' }); trade(a); place({ side: 'sell' }); trade(b); };
  trip(100, 106); trip(100, 95); trip(100, 102);       // +118, -102, +38 after $2 of fees each
  const s = e.stats('USD');
  assert.equal(s.trades, 3); assert.equal(s.net, 54); assert.equal(+s.winRate.toFixed(4), 66.6667);
  assert.equal(+s.profitFactor.toFixed(6), +(156 / 102).toFixed(6));
  assert.equal(s.maxDrawdown, 103);                    // equity peaks at 100119, just before the first exit fee
  assert.equal(e.account('USD').cash, 100054);
});

test('average price, adding and turning a position', () => {
  const { e, trade, place } = make();
  trade(100); place({ side: 'buy' }); trade(100); place({ side: 'buy' }); trade(104);
  assert.equal(e.position('NQ').avg, 102);
  place({ side: 'sell', qty: 3 }); trade(105);
  assert.equal(e.account('USD').realized, 120); assert.deepEqual([e.position('NQ').qty, e.position('NQ').avg], [-1, 105]);
  assert.equal(e.state.trades.length, 1);
});

test('safety limits stop new risk but never block closing', () => {
  const { e, trade, place } = make({ settings: { maxContracts: 2, maxOrdersDay: 2, maxLossDay: 50 } });
  trade(100);
  assert.match(e.check({ root: 'NQ', side: 'buy', type: 'market', qty: 3 }).reason, /largest order/);
  place({ side: 'buy', qty: 2 }); trade(100); place({ side: 'sell', type: 'limit', limit: 120 });
  assert.match(e.check({ root: 'NQ', side: 'buy', type: 'market', qty: 1 }).reason, /Daily limit/);
  assert.equal(e.close('NQ').ok, true); trade(98);
  e.setSettings({ maxOrdersDay: 0 });
  assert.match(e.check({ root: 'NQ', side: 'buy', type: 'market', qty: 1 }).reason, /loss limit/);
});

test('the slippage cap cancels a runaway market order', () => {
  const { trade, place } = make({ settings: { maxSlipTicks: 4 } });
  trade(100); const o = place({ side: 'buy' }); trade(102);
  assert.equal(o.status, 'cancelled'); assert.match(o.reason, /4 ticks/);
});

test('day orders end at the close of their own market', () => {
  assert.equal(dayEnd(Date.UTC(2026, 10, 4, 15), 'NQ'), Date.UTC(2026, 10, 4, 22));    // 17:00 EST
  assert.equal(dayEnd(Date.UTC(2026, 6, 6, 22), 'NQ'), Date.UTC(2026, 6, 7, 21));      // 17:00 EDT, next day
  assert.equal(dayEnd(Date.UTC(2026, 10, 4, 5), 'NIFTY'), Date.UTC(2026, 10, 4, 10));  // 15:30 IST
  const { e, clock, trade, place } = make();
  trade(100); const o = place({ side: 'buy', type: 'limit', limit: 90, tif: 'DAY' });
  clock.t = o.expiresAt; assert.deepEqual(e.expire(), [o]);
});

test('size from risk counts slippage and both fees', () => {
  // 10 points x $20 + 1 tick x $5 + 2 x $2.25 = $209.50 for each contract
  assert.deepEqual(sizeFromRisk({ risk: 1000, entry: 100, stop: 90, instrument: NQ, feePerUnit: 2.25, slippageTicks: 1 }), { qty: 4, perUnit: 209.5 });
  assert.equal(sizeFromRisk({ risk: 1000, entry: 100, stop: 100, instrument: NQ }), null);
});

test('rupee and dollar accounts stay apart, and an index is refused', () => {
  const { e, trade, place } = make({ root: 'EQ:SBIN', meta: { symbol: 'SBIN', tick: 0.05, pointValue: 1, kind: 'EQ', currency: 'INR' } });
  trade(800); place({ side: 'buy', qty: 100 }); trade(800); trade(810);
  assert.equal(e.summary('INR').open, 1000); assert.equal(e.summary('INR').margin, 80000); assert.equal(e.summary('USD').equity, 100000);
  e.setInstrument('IDX', { tick: 0.05, pointValue: 1, kind: 'INDEX' });
  assert.match(e.check({ root: 'IDX', side: 'buy', type: 'market', qty: 1 }).reason, /index/);
});

test('agent orders: off, confirm, and within limits', () => {
  const { e, trade } = make();
  trade(100);
  const req = { root: 'NQ', side: 'buy', type: 'market', qty: 1 };
  assert.equal(e.checkAgent(req).automatic, false);
  e.setSettings({ agent: { mode: 'limits', maxQty: 1, maxPerDay: 1, symbols: ['nq'] } });
  assert.equal(e.checkAgent(req).automatic, true);
  assert.match(e.checkAgent({ ...req, qty: 2 }).limitReason, /agent limit/);
  e.place(req, { origin: 'agent', agent: 'a' });
  assert.match(e.checkAgent(req).limitReason, /1 orders a day/);
  e.setSettings({ agent: { mode: 'off' } });
  assert.equal(e.checkAgent(req).ok, false);
});

test('state survives storage and bad rows are dropped', () => {
  const { e, trade, place } = make();
  trade(100); place({ side: 'buy', target: 120 }); trade(100);
  const back = new PaperEngine(JSON.parse(JSON.stringify(e.toJSON())), { now: () => START + 99 });
  back.onTrade('NQ', { price: 121, size: 1, side: 1 });
  assert.equal(back.account('USD').realized, 400);
  const s = normalizeState({ ...defaultState(START), orders: [{ id: 'x' }, null], positions: { NQ: { qty: 1 } }, fills: 'no' });
  assert.deepEqual([s.orders, s.positions, s.fills], [[], {}, []]);
  assert.equal(normalizeState({ v: 99 }).accounts.USD.cash, 100000);
});
