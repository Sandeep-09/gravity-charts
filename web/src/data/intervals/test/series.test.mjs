import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

// The hub against a scripted server, on Wednesday 21 October 2026, 11:00 in New York.
const MIN = 60000, HOUR = 60 * MIN, NOW = Date.UTC(2026, 9, 21, 15, 0), OPEN = Date.UTC(2026, 9, 20, 22, 0);
mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOW });
globalThis.location = { protocol: 'https:', host: 'chart.test' };
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null, setItem() {} } });
let socket;
globalThis.WebSocket = class {
  constructor() { this.readyState = 0; this.sent = []; socket = this; }
  send(s) { this.sent.push(JSON.parse(s)); }
  open() { this.readyState = 1; this.onopen(); }
  close() { this.readyState = 3; this.onclose(); }
  frame(m) { this.onmessage({ data: JSON.stringify(m) }); }
};
const SYMBOLS = [{ root: 'NQ', symbol: 'NQZ6', tick: 0.25, decimals: 2, exchange: 'CME' }, { root: 'GC', symbol: 'GCZ6', tick: 0.1, decimals: 1, exchange: 'CME' },
  { root: 'NIFTY_SPOT', symbol: 'NIFTY_SPOT', tick: 0.05, decimals: 2, kind: 'INDEX', provider: 'Dhan', volumeAvailable: false }];
let calls = [], routes = {};
globalThis.fetch = async (url) => {
  const u = new URL(url, 'https://chart.test'), path = u.pathname.slice(5), q = Object.fromEntries(u.searchParams);
  calls.push({ path, q });
  const body = path === 'symbols' ? SYMBOLS : await (routes[path] || (() => ({})))(q);
  return { ok: true, json: async () => structuredClone(body) };
};
const { hub } = await import('../../hub.js');
const { TradeSeries } = await import('../trade-series.js');
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
await flush(); socket.open();
const settle = async (n = 6) => { for (let i = 0; i < n; i++) { mock.timers.tick(1500); await flush(); } };
const live = (symbol, ...data) => socket.frame({ ch: 'trades', symbol, data });
const bar = (t, o, h, l, c, bv, sv) => ({ t, o, h, l, c, v: bv + sv, bv, sv, n: 1, fp: [[c * 4, sv, bv]] });
const open = async (t, root, tf) => { calls = []; const s = hub.getSeries(root, tf); t.after(() => { if (s.refs > 0) s.release(); routes = {}; }); await flush(); return s; };
const events = (s) => { const log = []; for (const e of ['reset', 'prepend', 'update']) s.on(e, (n) => log.push([e, n])); return log; };

test('45 minutes is built from 15-minute bars and stays live', async (t) => {
  const Q = 15 * MIN, at = (i) => OPEN + i * Q;
  routes = {
    bars: (q) => ({ bars: +(q.to ?? Infinity) < at(0) ? [] : [bar(at(0), 10, 12, 9, 11, 3, 1), bar(at(1), 11, 15, 11, 14, 2, 2), bar(at(2), 14, 14, 8, 9, 0, 5), bar(at(3), 9, 9, 9, 9, 1, 0)] }),
    trades: () => ({ trades: [[at(3) + 1, 9, 1, 1, null, 'a']] }),
  };
  const s = await open(t, 'NQ', 2700);
  assert.deepEqual(calls.filter((c) => c.path === 'bars').map((c) => c.q), [{ symbol: 'NQ', tf: '900', limit: '400', fp: '1' }]);
  assert.deepEqual(s.bars.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v, b.cvd]), [[at(0), 10, 15, 8, 9, 13, -3], [at(3), 9, 9, 9, 9, 1, -2]]);
  assert.equal(s.note('UTC'), null);
  const log = events(s), forming = s.bars[1];
  live('NQZ6', [at(4) + 5, 20, 4, 1, null, 'b']);
  assert.equal(s.bars[1], forming);
  assert.deepEqual([forming.h, forming.c, forming.v, forming.cvd], [20, 20, 5, 2]);
  live('NQZ6', [at(1) + 5, 30, 10, -1, null, 'late']);
  assert.deepEqual(s.bars.map((b) => [b.h, b.v, b.cvd]), [[30, 23, -13], [20, 5, -8]]);
  live('NQZ6', [at(6), 21, 1, 1, null, 'c']);
  assert.deepEqual(log, [['update', false], ['update', false], ['update', true]]);
  s.release();
  assert.equal(hub.series.size, 0, 'the base series is released too');
});

test('weeks merge daily bars, and older pages complete the first one', async (t) => {
  const day = (d) => Date.UTC(2026, 9, d - 1, 22, 0); // session of October d
  const all = [12, 13, 14, 15, 16, 19, 20, 21].map((d) => bar(day(d), d, d + 1, d - 1, d, 1, 0));
  routes = { bars: (q) => ({ bars: q.to ? all.slice(0, 2).filter((b) => b.t <= +q.to) : all.slice(2) }), trades: () => ({ trades: [[day(21) + 1, 21, 1, 1, null, 'a']] }) };
  const s = await open(t, 'NQ', 604800);
  assert.equal(calls.find((c) => c.path === 'bars').q.tf, '86400');
  assert.deepEqual(s.bars.map((b) => [b.t, b.o, b.c, b.v]), [[day(12), 14, 16, 3], [day(19), 19, 21, 3]]);
  assert.match(s.note('UTC'), /^The first bar may be incomplete: history is loaded from 13 Oct 22:00$/);
  const log = events(s);
  mock.timers.tick(1500); await flush(); await s.loadMore(5); await flush();
  assert.deepEqual(s.bars.map((b) => [b.t, b.o, b.c, b.v, b.cvd]), [[day(12), 12, 16, 5, 5], [day(19), 19, 21, 3, 8]]);
  assert.deepEqual(log.filter((e) => e[0] === 'prepend'), [['prepend', 0]]);
  assert.equal(s.note('UTC'), null);
});

test('an index has built intervals too, without volume or delta', async (t) => {
  const o = Date.UTC(2026, 9, 21, 3, 45), row = (i, c) => ({ t: o + i * 15 * MIN, o: c, h: c + 1, l: c - 1, c, v: null, bv: null, sv: null, n: 0, fp: [], volumeAvailable: false, flowCoverage: 'unavailable' });
  routes = { bars: (q) => ({ bars: q.to ? [] : [row(0, 100), row(1, 105), row(2, 95), row(3, 99)] }) };
  const s = await open(t, 'NIFTY_SPOT', 2700);
  assert.deepEqual(s.bars.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v]), [[o, 100, 106, 94, 95, null], [o + 45 * MIN, 99, 100, 98, 99, null]]);
  assert.ok(Number.isNaN(s.bars[0].cvd));
  const later = o + 46 * 15 * MIN; // past the stored part of the last bar
  socket.frame({ ch: 'price', symbol: 'NIFTY_SPOT', t: later, price: 110 });
  assert.equal(s.bars.at(-1).c, 110);
});

const print = (ts, price, id, side = 1) => [ts, price, 1, side, null, id];
/** A tape the server answers from the way it does: the last `limit` trades up to and including `to`. */
const tape = (rows) => { routes = { trades: (q) => ({ trades: rows.filter((r) => r[0] <= +(q.to ?? NOW)).slice(-q.limit) }) }; };
const trades = async (t, tf, limits) => {
  calls = []; const s = new TradeSeries(hub, 'NQ', tf, (path, q) => fetch('/api/' + path + '?' + new URLSearchParams(Object.entries(q).filter(([, v]) => v != null))).then((r) => r.json()), limits);
  s.refs = 1; t.after(() => { if (s.refs > 0) s.release(); routes = {}; }); return s;
};

test('tick bars page back to the session open and join live trades once', async (t) => {
  const old = print(OPEN - HOUR, 50, 'old'), rows = [old, ...[0, 1, 2, 2, 3, 4].map((m, i) => print(OPEN + m * MIN, 100 + i, 'r' + i))];
  tape(rows);
  const s = await trades(t, 'tick:2', { page: 3, trades: 100, bars: 100 });
  live('NQZ6', rows.at(-1), print(OPEN + 5 * MIN, 110, 'x'));  // one is in the answer already
  await settle();
  assert.deepEqual(s.bars.map((b) => [b.t < OPEN, b.o, b.c, b.n]), [[true, 50, 50, 1], [false, 100, 101, 2], [false, 102, 103, 2], [false, 104, 105, 2], [false, 110, 110, 1]]);
  assert.ok(Number.isNaN(s.bars[0].cvd)); assert.deepEqual(s.bars.slice(1).map((b) => b.cvd), [2, 4, 6, 7]);
  assert.equal(s.note('UTC'), null);
  const log = events(s);
  live('NQZ6', print(OPEN + 6 * MIN, 111, 'y', -1), print(OPEN + 7 * MIN, 112, 'z'));
  assert.deepEqual(s.bars.slice(-2).map((b) => [b.o, b.c, b.cvd]), [[110, 111, 6], [112, 112, 7]]);
  assert.deepEqual(log, [['update', true]]);
});

test('tick bars say when their history starts late, and why', async (t) => {
  tape([10, 11, 12].map((m) => print(OPEN + m * MIN, 100, 'r' + m)));
  const short = await trades(t, 'tick:1', { page: 100, trades: 1000, bars: 1000 }); await settle();
  assert.equal(short.note('UTC'), 'Bars start at 20 Oct 22:10, after the session open: earlier trades were not recorded');
  assert.ok(short.bars.every((b) => Number.isNaN(b.cvd)));
  short.release();

  tape(Array.from({ length: 60 }, (_, i) => print(OPEN + i * MIN, 100 + i, 'r' + i)));
  const capped = await trades(t, 'tick:1', { page: 10, trades: 30, bars: 1000 }); await settle();
  assert.equal(capped.bars.length, 30);
  assert.match(capped.note('UTC'), /^Bars start at 20 Oct 22:\d\d: only the latest trades are kept \(at most 30 trades and 1,000 bars\)$/);
  const n = calls.length; await capped.loadMore(); assert.equal(calls.length, n, 'and no more is requested');
  capped.release();

  const few = await trades(t, 'tick:1', { page: 100, trades: 1000, bars: 20 }); await settle();
  assert.equal(few.bars.length, 20);
  for (let i = 0; i < 3; i++) live('NQZ6', print(OPEN + (70 + i) * MIN, 1, 'n' + i));
  assert.ok(few.bars.length <= 22); assert.equal(few.bars.at(-1).t, OPEN + 72 * MIN);
});

test('tick bars reload after a reconnect and keep what they have when that fails', async (t) => {
  const rows = [0, 1, 2].map((m) => print(OPEN + m * MIN, 100 + m, 'r' + m)); tape(rows);
  const s = await trades(t, 'tick:1', { page: 100, trades: 1000, bars: 1000 }); await settle();
  rows.push(print(OPEN + 3 * MIN, 103, 'missed'));
  await s.load();
  assert.deepEqual(s.bars.map((b) => b.c), [100, 101, 102, 103]);
  routes = { trades: () => { throw new Error('offline'); } };
  const again = s.load(); live('NQZ6', print(OPEN + 4 * MIN, 104, 'meanwhile')); await again;
  assert.deepEqual(s.bars.map((b) => b.c), [100, 101, 102, 103, 104]);
  assert.equal(s.ready, true); assert.match(s.error, /offline/);
});

test('range bars open through the hub under their own name; an index has none', async (t) => {
  tape([print(OPEN, 100, 'a'), print(OPEN + 1, 101, 'b'), print(OPEN + 2, 101.25, 'c')]);
  const s = await open(t, 'NQ', 'range:4');
  assert.deepEqual(s.bars.map((b) => [b.o, b.h, b.l]), [[100, 101, 100], [101.25, 101.25, 101.25]]);
  assert.equal(hub.series.get('NQ|range:4'), s);
  const none = await open(t, 'NIFTY_SPOT', 'tick:10');
  assert.equal(none.ready, true); assert.equal(calls.length, 0); assert.match(none.note(), /no recorded trades/);
});

test('a formula follows its symbols and asks the server only for them', async (t) => {
  const at = (i) => OPEN + i * MIN;
  const data = { NQ: [bar(at(0), 100, 100, 100, 110, 1, 0), bar(at(1), 110, 120, 110, 120, 1, 0), bar(at(2), 120, 120, 120, 120, 1, 0)], GC: [bar(at(0), 10, 10, 10, 11, 1, 0), bar(at(2), 10, 10, 10, 10, 1, 0)] };
  routes = { bars: (q) => ({ bars: q.to ? [] : data[q.symbol] }), trades: (q) => ({ trades: [[at(2) + 1, q.symbol === 'NQ' ? 120 : 10, 1, 1, null, 'a' + q.symbol]] }) };
  socket.sent = [];
  hub.subscribe('=NQ/GC'); hub.focus('=NQ/GC');
  assert.deepEqual(socket.sent.map((m) => [m.op, m.symbol]), [['subscribe', 'NQ'], ['subscribe', 'GC'], ['focus', 'NQ']]);
  const s = await open(t, '=NQ/GC', 60);
  assert.deepEqual([...new Set(calls.map((c) => c.q.symbol))].sort(), ['GC', 'NQ']);
  assert.deepEqual(s.bars.map((b) => [b.t, b.o, b.c]), [[at(0), 10, 10], [at(2), 12, 12]], 'no bar where gold did not trade');
  assert.equal(s.sym.meta.decimals, 4); assert.equal(s.sym.lastPrice, 12);
  const log = events(s);
  live('NQZ6', [at(2) + 9, 130, 1, 1, null, 'b']);
  assert.equal(s.bars.at(-1).c, 13);
  live('NQZ6', [at(3) + 1, 140, 1, 1, null, 'c']);
  assert.equal(s.bars.length, 2, 'waits for the other symbol');
  live('GCZ6', [at(3) + 2, 14, 1, 1, null, 'd']);
  assert.deepEqual(s.bars.map((b) => b.c), [10, 13, 10]);
  assert.deepEqual(log.map((e) => e[1]), [false, false, true]);
  s.sym.loadBig(0); s.sym.ensureTape(0); s.sym.setBigMin(5);
  assert.ok(calls.every((c) => !String(c.q.symbol).includes('=')));
  socket.sent = []; hub.unsubscribe('=NQ/GC');
  assert.deepEqual(socket.sent.map((m) => [m.op, m.symbol]), [['unsubscribe', 'NQ'], ['unsubscribe', 'GC']]);
  s.release(); assert.equal(hub.series.size, 0);
});

test('a damaged formula and a formula on tick bars report the problem', async (t) => {
  const bad = await open(t, '=NQ/', 60);
  assert.deepEqual([bad.ready, bad.bars.length, bad.note()], [true, 0, 'This formula cannot be read']);
  hub.subscribe('=NQ/'); hub.focus('=NQ/'); hub.unsubscribe('=NQ/');
  const ticks = await open(t, '=NQ/GC', 'tick:10');
  assert.match(ticks.error, /time interval/); assert.equal(calls.length, 0);
});
