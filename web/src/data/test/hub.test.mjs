import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

// A fake server: scripted REST answers and WebSockets we open, close and feed by hand.
const NOW = Date.UTC(2026, 9, 21, 15, 0), MIN = 60000; // a Wednesday, 11:00 in New York
mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOW });
globalThis.location = { protocol: 'https:', host: 'chart.test' };
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null, setItem() {} } });
const sockets = [];
globalThis.WebSocket = class {
  constructor(url) { this.url = url; this.readyState = 0; this.sent = []; sockets.push(this); }
  send(s) { this.sent.push(JSON.parse(s)); }
  open() { this.readyState = 1; this.onopen(); }
  close() { this.readyState = 3; this.onclose(); }
  frame(m) { this.onmessage({ data: typeof m === 'string' ? m : JSON.stringify(m) }); }
};
const SYMBOLS = [
  { root: 'NQ', symbol: 'NQZ6', tick: 0.25, decimals: 2, exchange: 'CME', lastPrice: 100, lastTs: NOW - 10 },
  { root: 'GC', symbol: 'GCZ6', tick: 0.1, decimals: 1, exchange: 'CME' },
];
let calls = [], routes = {};
globalThis.fetch = async (url) => {
  const u = new URL(url, 'https://chart.test'), path = u.pathname.slice(5), q = Object.fromEntries(u.searchParams);
  calls.push({ path, q });
  const h = routes[path] || (() => (path === 'symbols' ? SYMBOLS : {}));
  const body = await h(q);
  return { ok: true, json: async () => structuredClone(body) };
};
const { hub, BigTradeFilter, fpRows, Series } = await import('../hub.js');
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
await flush();
const socket = () => sockets[sockets.length - 1];
const warn = console.warn;
const quietly = (t) => { console.warn = () => {}; t.after(() => { console.warn = warn; }); };

const T = Date.UTC(2026, 9, 20, 22, 0); // the current session's open, 18:00 in New York
const bar = (i, o, h, l, c, bv, sv, fp = []) => ({ t: T + i * MIN, o, h, l, c, v: bv + sv, bv, sv, n: 1, fp });
const trade = (ts, price, size, side, oid) => [ts, price, size, side, null, oid];
const live = (...data) => socket().frame({ ch: 'trades', symbol: 'NQZ6', data });
const deferred = () => { let resolve, reject; const p = new Promise((a, b) => { resolve = a; reject = b; }); return { p, resolve, reject }; };
/** A series of its own on NQ 1m, with bars 0..2 from REST where bar 2 is still forming. */
async function series(t, { trades = [trade(T + 2 * MIN + 1, 102, 3, 1, 'a')], bars } = {}) {
  routes = {
    bars: () => ({ symbol: 'NQZ6', bars: bars || [bar(0, 100, 101, 99, 100, 6, 4), bar(1, 100, 102, 100, 102, 5, 5), bar(2, 102, 102, 102, 102, 3, 0)] }),
    trades: () => ({ symbol: 'NQZ6', trades: typeof trades === 'function' ? trades() : trades }),
  };
  const s = new Series(hub, 'NQ', 60); s.refs = 1;
  t.after(() => { s.release(); routes = {}; });
  await flush();
  calls = [];
  return s;
}
const ohlcv = (b) => [b.o, b.h, b.l, b.c, b.v, b.bv, b.sv];

test('feed: subscribes on open, reconnects with growing delays, and resubscribes', () => {
  let reconnects = 0; const off = hub.feed.on('reconnect', () => reconnects++);
  assert.equal(socket().url, 'wss://chart.test/ws');
  hub.subscribe('NQ'); hub.subscribe('NQ'); hub.focus('NQ');
  socket().open();
  const subs = () => socket().sent.filter((m) => m.op === 'subscribe' && m.symbol === 'NQ');
  assert.equal(subs().length, 1);
  assert.deepEqual(socket().sent.at(-1), { op: 'focus', symbol: 'NQ' });
  assert.equal(reconnects, 0, 'the first open is not a reconnect');

  const n = sockets.length;
  socket().close();
  assert.equal(hub.feed.state, 'down');
  mock.timers.tick(499); assert.equal(sockets.length, n);
  mock.timers.tick(1); assert.equal(sockets.length, n + 1);
  socket().close();                       // this attempt fails too: wait longer
  mock.timers.tick(849); assert.equal(sockets.length, n + 1);
  mock.timers.tick(1); assert.equal(sockets.length, n + 2);
  socket().open();
  assert.equal(reconnects, 1);
  assert.equal(subs().length, 1);
  assert.equal(hub.feed.backoff, 500);

  hub.unsubscribe('NQ');
  assert.ok(!socket().sent.some((m) => m.op === 'unsubscribe'), 'one chart still shows NQ');
  hub.unsubscribe('NQ');
  assert.deepEqual(socket().sent.at(-1), { op: 'unsubscribe', symbol: 'NQ' });
  off();
});

test('feed: broken frames and frames for unknown symbols are ignored', () => {
  hub.sym('NQ');
  socket().frame('{"ch":"trades"');
  socket().frame({ ch: 'trades', symbol: 'ESZ6', data: [trade(NOW, 1, 1, 1)] });
  socket().frame({ ch: 'trades', symbol: 'NQZ6', data: [] });
  assert.equal(hub.sym('NQ').tape.length, 0);
});

test('symbols: a newer server price wins, an older one does not overwrite live state', () => {
  const s = hub.sym('NQ');
  s.lastPrice = 105; s.lastTs = NOW;
  hub.setSymbols([{ ...SYMBOLS[0], lastPrice: 90, lastTs: NOW - 1 }, SYMBOLS[1]]);
  assert.equal(s.lastPrice, 105);
  hub.setSymbols([{ ...SYMBOLS[0], lastPrice: 110, lastTs: NOW + 1 }, SYMBOLS[1]]);
  assert.equal(s.lastPrice, 110);
  hub.setSymbols({ error: 'bad' });
  assert.equal(hub.symbols.size, 2);
});

test('watchlist: deltas merge, removals drop, a full snapshot replaces', () => {
  const f = (m) => socket().frame({ ch: 'watch', ...m });
  f({ full: true, rows: [{ id: 'A', p: 1 }, { id: 'B', p: 1 }], pins: ['A'] });
  f({ rows: [{ id: 'B', p: 2 }, { id: 'C', p: 3 }], removed: ['A'] });
  assert.deepEqual([...hub.watchlist.values()], [{ id: 'B', p: 2 }, { id: 'C', p: 3 }]);
  assert.deepEqual(hub.pins, ['A']);
  f({ full: true, rows: [{ id: 'D' }] });
  assert.deepEqual([...hub.watchlist.keys()], ['D']);
});

test('series: the forming bar is rebuilt from trades and buffered live trades are not counted twice', async (t) => {
  const gate = deferred();
  routes = {
    bars: () => ({ symbol: 'NQZ6', bars: [bar(0, 100, 101, 99, 100, 6, 4), bar(1, 100, 100, 100, 100, 9, 0)] }),
    trades: () => gate.p,
  };
  const s = new Series(hub, 'NQ', 60); s.refs = 1; t.after(() => { s.release(); routes = {}; });
  await flush();
  assert.equal(s.ready, true, 'bars are drawable before the tape arrives');
  const a = trade(T + MIN + 5, 100, 4, 1, 'a'), b = trade(T + MIN + 9, 101, 2, -1, 'b'), c = trade(T + MIN + 20, 99, 1, -1, 'c');
  live(b, c);                                  // arrives while the tape request is running
  gate.resolve({ symbol: 'NQZ6', trades: [a, b] });
  await flush();
  assert.equal(s.bars.length, 2);
  assert.deepEqual(ohlcv(s.bars[1]), [100, 101, 99, 99, 7, 4, 3]);
  assert.deepEqual(fpRows(s.bars[1]), [[396, 1, 0], [400, 0, 4], [404, 2, 0]]);
  assert.equal(s.bars[1].cvd, 2 + 1);
});

test('series: live trades extend the last bar, open new ones, and late ones go to their own bar', async (t) => {
  const s = await series(t);
  const updates = []; s.on('update', (appended) => updates.push(appended));
  live(trade(T + 2 * MIN + 30, 103, 2, 1, 'b'));
  assert.deepEqual(ohlcv(s.bars[2]), [102, 103, 102, 103, 5, 5, 0]);
  live(trade(T + 4 * MIN + 1, 101, 1, -1, 'c'));                 // minute 3 had no trades
  assert.deepEqual(s.bars.map((b) => (b.t - T) / MIN), [0, 1, 2, 4]);
  live(trade(T + 2 * MIN + 59, 90, 4, -1, 'd'));                 // late print
  assert.deepEqual(ohlcv(s.bars[2]), [102, 103, 90, 103, 9, 5, 4], 'low and volume change, the close does not');
  assert.equal(s.bars[3].c, 101);
  live(trade(T + 3 * MIN + 5, 50, 1, 1, 'e'));                   // no such bar: not invented mid-series
  assert.equal(s.bars.length, 4);
  assert.deepEqual(updates, [false, true, false, false]);
});

test('series: a late trade also corrects the cumulative delta of every bar after it', async (t) => {
  const s = await series(t);
  live(trade(T + 3 * MIN + 1, 102, 1, 1, 'b'));
  live(trade(T + 1 * MIN + 1, 101, 10, -1, 'late'));
  assert.deepEqual(s.bars.map((b) => b.cvd), [2, -8, -5, -4]);
});

test('series: cumulative delta restarts at the session open and is blank without order flow', async (t) => {
  const open = Date.UTC(2026, 9, 20, 22, 0); // 18:00 New York
  const at = (i, over) => ({ ...bar(0, 1, 1, 1, 1, 5, 2), t: open + i * MIN, ...over });
  const s = await series(t, { bars: [at(-2), at(-1), at(0), at(1, { flowCoverage: 'unavailable' }), at(2)], trades: [trade(open + 2 * MIN, 1, 5, 1, 'x')] });
  assert.ok(s.bars.slice(0, 2).every((b) => Number.isNaN(b.cvo) && Number.isNaN(b.cvd)), 'the open of the first session is not loaded');
  assert.deepEqual([s.bars[2].cvo, s.bars[2].cvd], [0, 3]);
  assert.ok(Number.isNaN(s.bars[3].cvd));
  assert.deepEqual([s.bars[4].cvo, s.bars[4].cvd], [3, 8], 'the total carries on after a bar without flow');
  live(trade(open + 3 * MIN, 1, 4, -1, 'y'));
  assert.deepEqual([s.bars[5].cvo, s.bars[5].cvd], [8, 4]);
});

test('resync after a reconnect replaces the tail, keeps older bars and adds what was missed', async (t) => {
  const s = await series(t);
  const oldest = s.bars[0];
  routes.bars = (q) => { if (q.to) return { symbol: 'NQZ6', bars: [] }; assert.equal(+q.from, T); return { symbol: 'NQZ6', bars: [oldest, bar(1, 100, 109, 100, 102, 8, 5), bar(2, 102, 104, 102, 104, 3, 1), bar(3, 104, 104, 104, 104, 2, 0)] }; };
  routes.trades = () => ({ symbol: 'NQZ6', trades: [trade(T + 3 * MIN + 1, 104, 2, 1, 'm')] });
  socket().close(); mock.timers.tick(10000); socket().open();
  live(trade(T + 3 * MIN + 9, 105, 1, 1, 'n'));
  await flush();
  assert.deepEqual(s.bars.map((b) => [b.h, b.v]), [[101, 10], [109, 13], [104, 4], [105, 3]]);
  assert.deepEqual(s.bars.map((b) => b.cvd), [2, 5, 7, 10]);
});

test('a failed resync keeps the bars and the trades that arrived meanwhile', async (t) => {
  const s = await series(t);
  const gate = deferred(); routes.bars = () => gate.p;
  const done = s.resync();
  live(trade(T + 2 * MIN + 30, 103, 2, 1, 'b'));
  gate.reject(new Error('offline')); await done;
  assert.deepEqual(ohlcv(s.bars[2]), [102, 103, 102, 103, 5, 5, 0]);
  live(trade(T + 2 * MIN + 31, 104, 1, 1, 'c'));
  assert.equal(s.bars[2].v, 6);
  assert.equal(s.bars[2].cvd, 2 + 0 + 6);
});

test('overlapping resyncs (chart and provider reconnect together) neither lose nor repeat trades', async (t) => {
  const tape = [trade(T + 2 * MIN + 1, 102, 3, 1, 'a')];
  const s = await series(t, { trades: () => tape });
  const gates = [deferred(), deferred()]; let k = 0;
  const rest = { symbol: 'NQZ6', bars: s.bars.map(({ fpm, ...b }) => b) };
  routes.bars = () => gates[k++]?.p ?? rest;
  const first = s.resync(), second = s.resync();
  const b = trade(T + 2 * MIN + 30, 103, 2, 1, 'b');
  live(b); tape.push(b);
  gates[0].resolve(rest); await flush();
  const c = trade(T + 3 * MIN + 1, 104, 1, 1, 'c');
  live(c);                                       // not in the tape answer yet
  gates[1].resolve(rest); await Promise.all([first, second]); await flush();
  assert.deepEqual(s.bars.map((x) => x.v), [10, 10, 5, 1]);
  assert.deepEqual(s.bars.map((x) => x.cvd), [2, 2, 7, 8]);
});

test('older pages are prepended once; an empty page pauses paging for a minute', async (t) => {
  const s = await series(t);
  mock.timers.tick(1400);
  const added = []; s.on('prepend', (n) => added.push(n));
  routes.bars = (q) => ({ symbol: 'NQZ6', bars: +q.to === T - 1 ? [bar(-2, 1, 1, 1, 1, 1, 0), bar(-1, 1, 1, 1, 1, 1, 0), bar(0, 9, 9, 9, 9, 9, 9)] : [] });
  await Promise.all([s.loadMore(), s.loadMore()]);
  assert.deepEqual(added, [2], 'the overlapping bar is dropped and the second call waits');
  assert.deepEqual(s.bars.map((b) => (b.t - T) / MIN), [-2, -1, 0, 1, 2]);
  assert.ok(Number.isNaN(s.bars[0].cvd), 'the previous session is loaded from its last minutes only');
  assert.equal(s.bars[2].cvd, 2);
  await s.loadMore();
  assert.equal(s.hasMore, false);
  calls = []; await s.loadMore();
  assert.equal(calls.length, 0);
  mock.timers.tick(60001); await s.loadMore();
  assert.equal(calls.filter((c) => +c.q.to === T - 2 * MIN - 1).length, 1);
});

// ---- background history for session studies
const HOUR = 60 * MIN;
/** A server holding one bar per `tf` seconds of every CME session from `days` sessions back up to NOW. */
function recorded(tf, days, root = 'NQ') {
  const rows = [], step = tf * 1000, first = Date.UTC(2026, 9, 20, 22, 0); // the current session's open
  for (let d = days - 1; d >= 0; d--) {
    const open = first - d * 24 * HOUR;
    for (let at = open; at < open + 23 * HOUR && at < NOW; at += step) rows.push({ t: at, o: 1, h: 1, l: 1, c: 1, v: 2, bv: 1, sv: 1, n: 1, fp: [] });
  }
  routes = {
    trades: (q) => ({ symbol: root + 'Z6', trades: [trade(+q.from, 1, 2, 1, 'x')] }),
    bars: (q) => ({ symbol: root + 'Z6', bars: rows.filter((b) => b.t <= +(q.to ?? NOW)).slice(-q.limit) }),
  };
  return first;
}
async function opened(t, tf) {
  const s = new Series(hub, 'NQ', tf); s.refs = 1; calls = [];
  t.after(() => { s.release(); s.gen++; routes = {}; });
  await flush();
  return s;
}
const settle = async (rounds = 20) => { for (let i = 0; i < rounds; i++) { mock.timers.tick(1500); await flush(); } };
const pages = () => calls.filter((c) => c.path === 'bars');

test('history: the first page is unchanged, then the previous session loads in the background', async (t) => {
  const open = recorded(60, 5);
  hub.barsHint = 0;
  const s = await opened(t, 60);
  assert.equal(s.ready, true);
  assert.equal(s.bars.length, 400, 'drawn from the usual first page');
  assert.ok(s.bars[0].t > open, 'which starts inside the session');
  await settle();
  assert.ok(s.bars[0].t <= open - 24 * HOUR, 'the whole previous session is loaded');
  assert.ok(s.bars.length < 3500);
  const n = pages().length; await settle();
  assert.equal(pages().length, n, 'and paging stops there');
  assert.ok(pages().every((c) => c.q.fp === '1' && c.q.tf === '60'), 'same request format');
});

test('history: a short recording ends the paging, and a failed page is asked for again', async (t) => {
  quietly(t);
  recorded(60, 1);
  const short = await opened(t, 60);
  await settle();
  assert.equal(short.hasMore, false);
  assert.ok(pages().length <= 4, `${pages().length} requests`);
  short.release(); short.gen++;

  const open = recorded(60, 3), serve = routes.bars; let failures = 0;
  const s = await opened(t, 60);
  routes.bars = (q) => { if (failures++ < 2) throw new Error('offline'); return serve(q); };
  await settle();
  assert.ok(s.bars[0].t <= open - 24 * HOUR);
});

test('history: very short intervals do not pull a whole session, and a released series stops', async (t) => {
  recorded(1, 1);
  const fast = await opened(t, 1);
  await settle();
  assert.equal(fast.bars.length, 1400, 'the first page and one older page, as before');
  recorded(60, 5);
  const s = await opened(t, 60);
  s.release(); calls = [];
  await settle();
  assert.equal(pages().length, 0);
});

test('a failed first load reports the error and retries', async (t) => {
  routes = { bars: () => { throw new Error('bars 503'); }, trades: () => ({ symbol: 'NQZ6', trades: [] }) };
  const s = new Series(hub, 'NQ', 60); s.refs = 1; t.after(() => { s.release(); routes = {}; });
  await flush();
  assert.equal(s.ready, false); assert.match(s.error, /503/);
  routes.bars = () => ({ symbol: 'NQZ6', bars: [bar(0, 1, 1, 1, 1, 1, 0)] });
  mock.timers.tick(3000); await flush();
  assert.equal(s.ready, true); assert.equal(s.error, null);
});

test('released series stop following the symbol', async (t) => {
  const s = await series(t);
  const a = hub.getSeries('NQ', 300), b = hub.getSeries('NQ', 300);
  assert.equal(a, b);
  a.release(); assert.equal(hub.series.get('NQ|300'), a);
  a.release(); assert.equal(hub.series.has('NQ|300'), false);
  s.release();
  live(trade(T + 9 * MIN, 100, 1, 1, 'z'));
  assert.equal(s.bars.length, 3);
});

test('big trades: fills of one order merge, equal prints within 100 ms merge, anything else splits', () => {
  const out = []; const f = new BigTradeFilter((g) => out.push([g.t, g.price, g.vol, g.side, g.n]));
  f.push([1000, 100, 10, 1, 'A']); f.push([1001, 102, 30, 1, 'A']);   // one aggressor at two prices
  f.push([2000, 100, 5, 1, 0]); f.push([2090, 100, 6, 1, 0]); f.push([2101, 100, 7, 1, 0]); // the period runs from the first print
  f.push([2102, 100, 1, -1, 0]);
  f.flush(); f.flush();
  assert.deepEqual(out, [[1001, 101.5, 40, 1, 2], [2090, 100, 11, 1, 2], [2101, 100, 7, 1, 1], [2102, 100, 1, -1, 1]]);
});

test('big trades: paging back keeps live rows; changing the threshold discards answers for the old one', async (t) => {
  quietly(t);
  const s = hub.sym('GC'); assert.equal(s.bigMin, 30);
  const gates = {}; routes = { bigtrades: (q) => (gates[`${q.from}-${q.min}`] = deferred()).p }; t.after(() => { routes = {}; });
  s.loadBig(1000); await flush();
  s.addBig([5000, 1, 40, 1], true);
  gates['1000-30'].resolve({ symbol: 'GCZ6', trades: [[1500, 1, 31, 1], [2000, 1, 32, 1]] }); await flush();
  s.loadBig(1200); assert.equal(s.bigLoadedFrom, 1000, 'already covered');
  s.loadBig(500); await flush();
  assert.equal(+calls.at(-1).q.to, 999);
  gates['500-30'].resolve({ symbol: 'GCZ6', trades: [[600, 1, 33, 1]] }); await flush();
  assert.deepEqual(s.big.map((r) => r[0]), [600, 1500, 2000, 5000]);
  s.loadBig(100); await flush();
  s.setBigMin(60); await flush();
  gates['100-30'].resolve({ symbol: 'GCZ6', trades: [[200, 1, 34, 1]] }); await flush();
  assert.deepEqual(s.big, []);
  gates['100-60'].reject(new Error('offline')); await flush();
  assert.equal(s.bigLoadedFrom, Infinity, 'a failed page can be asked for again');
});

test('CME keeps the broker bar when the tape is empty', async t => {
  const last = { ...bar(2, 101, 103, 100, 102, 0, 0), v: 42, n: 0 };
  const s = await series(t, { bars: [last], trades: [] });
  assert.deepEqual(ohlcv(s.bars.at(-1)), ohlcv(last));
  await s.resync();
  assert.deepEqual(ohlcv(s.bars.at(-1)), ohlcv(last));
});

test('resync backs off, recovers and cancels retries on release', async t => {
  const s = await series(t);
  s.holdMoreUntil = Infinity;
  const ok = routes.bars;
  let attempts = 0;
  routes.bars = () => {
    if (++attempts === 3) return ok();
    throw new Error('offline');
  };
  const advance = async ms => { mock.timers.tick(ms); await flush(); };
  await s.resync();
  await advance(999); assert.equal(attempts, 1);
  await advance(1); assert.equal(attempts, 2);
  await advance(1999); assert.equal(attempts, 2);
  await advance(1); assert.equal(attempts, 3);
  await advance(60000); assert.equal(attempts, 3);
  await s.resync();
  await advance(1000); assert.equal(attempts, 5);
  s.release();
  await advance(60000); assert.equal(attempts, 5);
});

test('release during resync discards a queued reconnect and late reply', async t => {
  const s = await series(t);
  const gate = deferred();
  routes.bars = () => gate.p;
  const pending = s.resync();
  s.resync();
  s.release();
  gate.resolve({ bars: [] });
  await pending;
  assert.equal(calls.length, 1);
  assert.equal(s.bars.length, 3);
});

test('a pending retry stops when the active contract changes', async t => {
  const s = await series(t);
  s.holdMoreUntil = Infinity;
  routes.bars = () => { throw new Error('offline'); };
  await s.resync();
  t.after(() => hub.setSymbols(SYMBOLS));
  hub.setSymbols([{ ...SYMBOLS[0], symbol: 'NQH7' }, SYMBOLS[1]]);
  mock.timers.tick(60000); await flush();
  assert.equal(pages().length, 1);
});

test('a failed tape resync retries the tail and coalesces reconnects during the retry', async t => {
  const s = await series(t);
  s.holdMoreUntil = Infinity;
  const gate = deferred(), ok = routes.trades;
  let attempts = 0;
  routes.trades = () => {
    if (++attempts === 1) throw new Error('offline');
    return attempts === 2 ? gate.p : ok();
  };
  await s.resync();
  mock.timers.tick(1000); await flush();
  assert.equal(attempts, 2);
  const pending = s.resync();
  mock.timers.tick(30000); await flush();
  assert.equal(pages().length, 2);
  gate.resolve(ok()); await pending;
  assert.equal(attempts, 3);
  assert.equal(s.bars.at(-1).v, 3);
});

test('trades from a later interval leave the broker bar in place', async t => {
  const last = { ...bar(1, 101, 103, 100, 102, 0, 0), v: 42, n: 0, flowCoverage: 'unavailable' };
  const s = await series(t, { bars: [last] });
  assert.deepEqual(s.bars.map(b => b.v), [42, 3]);
});

test('tape pages never split a millisecond, and a session study reaches past 12 hours', async () => {
  const sym = hub.sym('NQ'), LIMIT = 50000, start = NOW - 14 * 3600000, all = [];
  for (let i = 0; i < LIMIT + 1000; i++) all.push([start + Math.floor(i / 3) * 1000, 100, 1, 1, null, i]); // three prints share each ms
  sym.tapeHist = null; sym.tapeFrom = null;
  routes.trades = (q) => { const r = q.to ? all.filter(t => t[0] <= +q.to) : all; return { trades: r.slice(-LIMIT) }; };
  const from = NOW - 3600000, open = NOW - 17 * 3600000;
  sym.ensureTape(from, open); await flush(); sym.ensureTape(from, open); await flush();
  assert.equal(sym.tapeHist.length, all.length);
  assert.deepEqual(sym.tapeHist.map(t => t[5]), all.map(t => t[5]));
  assert.equal(sym.tapeFrom, 0);
  // without a session open to reach, 12 hours stay the limit
  sym.tapeHist = null; sym.tapeFrom = NOW - 12.5 * 3600000; calls = [];
  sym.ensureTape(open); await flush(); assert.equal(calls.length, 0);
  sym.ensureTape(open, open); await flush(); assert.equal(calls.length, 1);
  sym.tapeHist = null; sym.tapeFrom = null; delete routes.trades;
});
