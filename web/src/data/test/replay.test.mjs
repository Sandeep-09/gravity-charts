import test from 'node:test';
import assert from 'node:assert/strict';
import { barEnd, replayable, stepCutoff, zonedTime, zonedInput, formingBar, knownBars, guardURL, guardBody, guardedRequest, TimeWindow, loadAll, ReplaySymbol, ReplaySeries, PracticeAccount } from '../replay.js';
import { Emitter } from '../../util.js';

const T = Date.UTC(2026, 9, 5, 14, 0), M = 60000;
const bar = (t, o, h, l, c, extra = {}) => ({ t, o, h, l, c, v: 10, bv: 6, sv: 4, n: 3, fp: [[o * 4, 4, 6]], cvo: 0, cvd: 2, ...extra });
// three 5-minute bars, then a gap, then one more
const BARS = [bar(T, 10, 12, 9, 11), bar(T + 5 * M, 11, 15, 11, 14), bar(T + 10 * M, 14, 14, 8, 9), bar(T + 60 * M, 9, 20, 9, 19)];
const five = { tf: 300, now: T + 200 * M };

test('stepping walks whole bars, skips gaps and comes back the same way', () => {
  const walk = [T + 5 * M]; for (let i = 0; i < 4; i++) walk.push(stepCutoff(BARS, walk.at(-1), 1, five));
  assert.deepEqual(walk.map(x => (x - T) / M), [5, 10, 15, 65, 65], 'stops at the end');
  let c = walk.at(-1); const back = []; for (let i = 0; i < 4; i++) back.push(((c = stepCutoff(BARS, c, -1, five)) - T) / M);
  assert.deepEqual(back, [15, 10, 5, 5]);
});
test('a finer step stops at every part and at the bar end', () => {
  const o = { ...five, res: 120 }, seen = []; let c = T + 5 * M; // 2-minute steps in a 5-minute bar
  for (let i = 0; i < 4; i++) seen.push(((c = stepCutoff(BARS, c, 1, o)) - T) / M);
  assert.deepEqual(seen, [7, 9, 10, 12]);
  assert.equal((stepCutoff(BARS, T + 10 * M, -1, o) - T) / M, 9); assert.equal((stepCutoff(BARS, T + 7 * M, -1, o) - T) / M, 5);
});
test('a bar still forming now cannot be replayed', () => {
  assert.equal(replayable(BARS, 300, '', T + 14 * M), 2); assert.equal(replayable(BARS, 300, '', T + 15 * M), 3); assert.equal(barEnd(BARS, 3, 300), T + 65 * M);
});
test('known bars never include one that has not finished, unless its finished parts are given', () => {
  const at = m => knownBars(BARS, T + m * M, { tf: 300 }).length;
  assert.deepEqual([0, 4, 5, 9, 10, 15, 40, 64, 65].map(at), [0, 0, 1, 1, 2, 3, 3, 3, 4]);
  const parts = [bar(T + 5 * M, 11, 12, 11, 12, { bv: 5, sv: 1, v: 6, fp: [[44, 1, 5]] }), bar(T + 6 * M, 12, 13, 10, 10, { bv: 1, sv: 3, v: 4, fp: [[44, 2, 0], [40, 1, 1]] }), bar(T + 7 * M, 10, 15, 10, 14)];
  // 7.5 minutes in: the third minute is unfinished, so its high of 15 is not known
  const f = knownBars(BARS, T + 7.5 * M, { tf: 300, res: 60, parts }).at(-1);
  assert.deepEqual([f.t, f.o, f.h, f.l, f.c, f.v, f.bv, f.sv, f.cvo, f.cvd], [T + 5 * M, 11, 13, 10, 10, 10, 6, 4, 0, 2]);
  assert.deepEqual(f.fp, [[40, 1, 1], [44, 3, 5]]);
  assert.equal(formingBar(BARS[1], parts, T + 5.5 * M, 60), null);
});
test('typed dates are read in the chart time zone, across a clock change', () => {
  assert.equal(zonedTime('2026-10-05T09:15', 'Asia/Kolkata'), Date.UTC(2026, 9, 5, 3, 45));
  assert.equal(zonedTime('2026-11-02T09:30', 'America/New_York'), Date.UTC(2026, 10, 2, 14, 30)); // winter time from 1 November
  assert.equal(zonedTime('2026-10-30T09:30', 'America/New_York'), Date.UTC(2026, 9, 30, 13, 30));
  assert.equal(zonedInput(Date.UTC(2026, 9, 5, 3, 45), 'Asia/Kolkata'), '2026-10-05T09:15'); assert.ok(Number.isNaN(zonedTime('', 'UTC')));
});

test('requests are cut to the clock and today-only paths are refused', () => {
  assert.equal(guardURL('/api/bars?symbol=NQ&tf=60', T).params.to, String(T - 1));
  assert.equal(guardURL(`/api/profile?symbol=NQ&to=${T + 5}`, T).params.to, String(T - 1));
  assert.equal(guardURL(`/api/profile?symbol=NQ&to=${T - 9}`, T).params.to, String(T - 9));
  for (const u of ['/api/options?symbol=NIFTY', '/api/ext/cot?symbol=NQ', '/api/book?symbol=NQ', '/api/lvn?symbol=NQ', '/other/bars']) assert.equal(guardURL(u, T), null, u);
});
test('answers lose the bar, column and prints the clock has not passed', () => {
  assert.deepEqual(guardBody('bars', { tf: '300', symbol: 'NQ' }, { bars: BARS }, T + 12 * M).bars.map(b => b.c), [11, 14]);
  assert.deepEqual(guardBody('trades', {}, { trades: [[T - 1], [T], [T + 1]] }, T).trades, [[T - 1]]);
  assert.deepEqual(guardBody('heatmap', {}, { res: 1000, cols: [{ t: T - 1000 }, { t: T - 999 }, { t: T }] }, T).cols, [{ t: T - 1000 }]);
  const day = Date.UTC(2026, 9, 4, 22), daily = { bars: [bar(day - 72 * 3600000, 1, 2, 1, 2), bar(day, 10, 99, 1, 50)] };
  const cut = traded => guardBody('bars', { tf: 86400, symbol: 'NQ' }, daily, T, { tradedSince: () => traded }).bars;
  assert.deepEqual(cut(true).map(b => [b.o, b.h, b.l, b.c, b.v]), [[1, 2, 1, 2, 10], [10, 10, 10, 10, 0]], 'today keeps only its open');
  assert.equal(cut(false).length, 1);
});
test('the guarded fetch filters even when a server ignores the end time', async () => {
  let asked; const get = guardedRequest({ clock: () => T + 5 * M, request: async u => { asked = u; return Response.json({ bars: BARS }); } });
  assert.deepEqual((await (await get('/api/bars?symbol=NQ&tf=300')).json()).bars.map(b => b.t), [T]); assert.match(asked, new RegExp(`to=${T + 5 * M - 1}`));
  await assert.rejects(get('/api/options?symbol=NIFTY'), /Not available/);
});

test('a window loads only what is missing, in both directions', async () => {
  const asked = [], w = new TimeWindow(async (a, b) => { asked.push([a, b]); return [[a]]; });
  await w.ensure(100, 200); await w.ensure(120, 180); await w.ensure(50, 250); await w.ensure(900, 950);
  assert.deepEqual(asked, [[100, 200], [50, 100], [200, 250], [900, 950]]); assert.deepEqual(w.rows, [[900]]); assert.deepEqual(w.before(900), []);
});
test('paging keeps prints that share the millisecond where a page ends', async () => {
  const all = Array.from({ length: 120000 }, (_, i) => [T + Math.floor(i / 7), i]);
  const api = async (_, q) => ({ trades: all.filter(t => t[0] >= q.from && t[0] <= q.to).slice(0, q.limit) });
  assert.deepEqual(await loadAll(api, 'trades', {}, T, T + 1e6), all);
});

const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)); };
test('tape, big trades and book hold data that is fetched but not yet known', async () => {
  const real = Object.assign(new Emitter(), { root: 'NQ', meta: { tick: .25, symbol: 'NQZ6', lastPrice: 999, prevClose: 998, dayVolume: 5 }, bigMin: 50 });
  const prints = Array.from({ length: 600 }, (_, i) => [T + i * 1000, 100 + i, 1, 1]);
  const api = async (kind, q) => kind === 'heatmap' ? { cols: [0, 1, 2, 3].map(i => ({ t: T + i * 1000, b: [[8, i + 1], [9, 5]], a: [[11, 2], [10, 1]] })) } : { trades: prints.filter(t => t[0] >= q.from && t[0] <= q.to) };
  const sym = new ReplaySymbol(real, api, 60); assert.equal(sym.meta.lastPrice, undefined); assert.equal(sym.meta.prevClose, undefined);
  const got = []; sym.on('trades', d => got.push(...d));
  sym.advance(T + 2500, 101, { step: 1000, book: true, tape: true }); await settle();
  assert.ok(sym.prints.rows.length > 30, 'read ahead'); assert.deepEqual(sym.tape.map(t => t[1]), [100, 101, 102]); assert.equal(sym.lastTs, T + 2499);
  assert.equal(sym.book.ts, T + 1000, 'the column of second 2 is still being written'); assert.deepEqual(sym.book.bids, [[9, 5], [8, 2]]); assert.deepEqual(sym.book.asks, [[10, 1], [11, 2]]);
  sym.advance(T + 4000, 103, { step: 1000, book: true, tape: true }); assert.deepEqual(got.map(t => t[1]), [103]); assert.equal(sym.book.ts, T + 3000);
  sym.advance(T + 1000, 100, { step: 1000, book: true, tape: true }); assert.deepEqual(sym.tape.map(t => t[1]), [100]); assert.equal(sym.book.ts, T);
  sym.advance(T + 20000, 100, { step: 1000, book: true, tape: true }); await settle(); assert.equal(sym.book, null); assert.equal(sym.bookStatus, 'missing');
});
test('the replay series rebuilds the open bar and says when it cannot', async () => {
  const real = Object.assign(new Emitter(), { root: 'NQ', tf: 300, tfms: 300000, bars: BARS, release() { this.released = true; } });
  const s = new ReplaySeries(real, async (_, q) => ({ bars: q.from < T + 10 * M ? [bar(T + 5 * M, 11, 12, 11, 12)] : [] }), { res: 60 });
  s.update(T + 7 * M); assert.equal(s.state, 'loading'); assert.equal(s.bars.length, 1); await settle();
  assert.equal(s.state, 'partial'); assert.deepEqual([s.bars.length, s.bars[1].h], [2, 12]);
  s.update(T + 61 * M); await settle(); assert.equal(s.state, 'missing'); assert.equal(s.bars.length, 3);
  s.release(); assert.equal(real.released, true);
});

test('practice account: averages, partial close, reversal and fees', () => {
  const a = new PracticeAccount({ balance: 1000, pointValue: 2, commission: 1 });
  a.order(1, 1, 100, 1); a.order(1, 3, 104, 2); assert.equal(a.average, 103); assert.equal(a.open(105), 16);   // (105-103)*4*2
  a.order(-1, 2, 106, 3); assert.equal(a.realized, 12); assert.equal(a.position, 2);                         // (106-103)*2*2
  a.order(-1, 5, 101, 4); assert.equal(a.realized, 4); assert.equal(a.position, -3); assert.equal(a.average, 101); // (101-103)*2*2 = -8
  assert.equal(a.fees, 11); assert.equal(a.equity(100), 1000 + 4 - 11 + 6);
  assert.equal(a.rewind(3), 2); assert.equal(a.position, 4); assert.equal(a.realized, 0); assert.equal(a.fees, 4);
  a.flatten(103, 5); assert.equal(a.position, 0); assert.equal(a.order(1, 0, 1, 1), null); assert.equal(a.order(1, 1, NaN, 1), null);
});
