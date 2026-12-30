import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyse, applyPrints, atmIv, expectedMove, iv30, maxPain, position, prepare, skew25, volumeChanges } from '../src/options/analysis.js';
import { cdf, exposure, greeks, impliedVol, optionPrice } from '../src/options/maths.js';
import { createOptionsApi, OptionsService, volatilityContext } from '../src/options/index.js';
import { parseCboe, parseDhan, STAND_INS, zoneTime } from '../src/options/sources.js';
import { NOW, syntheticChain } from './options-fixture.js';

const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b}`);
const YEAR = 365 * 86400e3;
const plain = { tradeSide: false };
const one = (over = {}) => ({ key: 'k', expiry: '2027-11-04', am: false, expiryMs: NOW + YEAR, right: 'C', strike: 100, bid: null, ask: null, last: null, lastMs: null, iv: 0.2, oi: 10, vol: 0, delta: null, gamma: null, ...over });
const chainOf = (contracts, over = {}) => ({ asOf: NOW, spot: 100, multiplier: 100, contracts, prints: [], ...over });

test('Greeks match hand-worked numbers', () => {
  // S = K = 100, volatility 20%, one year: d1 = 0.1, d2 = -0.1, density at 0.1 = 0.3969525
  near(cdf(0.1), 0.539827837277); near(cdf(-1.96), 0.024997895148); near(cdf(8), 1, 1e-14);
  const c = greeks({ S: 100, K: 100, sigma: 0.2, T: 1, right: 'C' }), p = greeks({ S: 100, K: 100, sigma: 0.2, T: 1, right: 'P' });
  near(c.gamma, 0.3969525475 / 20, 1e-9);         // 0.0198476
  near(c.delta, 0.5398278); near(p.delta, -0.4601722);
  near(c.vega, 0.3969525475, 1e-9);
  near(c.vanna, 0.3969525475 * 0.1 / 0.2, 1e-9);  // 0.1984763
  near(c.charm, -0.3969525475 * 0.1 / 2 / 365, 1e-9);
  near(optionPrice({ S: 100, K: 100, sigma: 0.2, T: 1, right: 'C' }), 7.9655674, 1e-6);
});

test('vanna and charm have the right sign and size against small changes', () => {
  const at = x => greeks({ S: 100, K: 110, sigma: 0.25, T: 0.5, right: 'C', ...x }), g = at({}), h = 1e-5;
  near((at({ sigma: 0.25 + h }).delta - at({ sigma: 0.25 - h }).delta) / (2 * h), g.vanna, 1e-6);
  near((at({ T: 0.5 - h }).delta - at({ T: 0.5 + h }).delta) / (2 * h) / 365, g.charm, 1e-8);
});

test('gamma exposure matches a hand-worked number', () => {
  // 10 contracts x 0.0198476 x 100 shares x 100^2 x 1% = $1,984.76 for a 1% move
  near(exposure(10, greeks({ S: 100, K: 100, sigma: 0.2, T: 1, right: 'C' }), 100, 100).gex, 1984.7627, 0.001);
  const a = analyse({ chain: chainOf([one(), one({ key: 'p', right: 'P', oi: 4 })]), source: plain, now: NOW });
  near(a.totals.gex, 1984.7627 * 0.6, 0.001); near(a.totals.absGex, 1984.7627 * 1.4, 0.001);
  near(a.totals.dex, (10 * 0.5398278 + 4 * 0.4601722) * 100 * 100, 0.1);
  near(a.curve.points[60][1], a.totals.gex, 1e-6, 'the curve passes through today’s value');
});

test('implied volatility is recovered, and impossible prices give none', () => {
  const o = { S: 100, K: 105, T: 0.3, right: 'P' };
  near(impliedVol({ ...o, price: optionPrice({ ...o, sigma: 0.31 }) }), 0.31, 1e-6);
  assert.equal(impliedVol({ ...o, price: 4.9 }), null);           // below what exercise is worth
});

test('missing Greeks stay missing: never zero, counted, and open interest is kept', () => {
  const chain = chainOf([one({ iv: null }), one({ key: 'b', strike: 110, iv: null, oi: null, vol: null })]);
  const a = analyse({ chain, source: plain, now: NOW });
  assert.equal(a.rows[0].gex, null); assert.equal(a.rows[0].callOi, 10); assert.equal(a.rows[1].callOi, null); assert.equal(a.rows[1].callVol, null);
  assert.equal(a.totals.gex, null); assert.equal(a.levels.callWall, 100); assert.equal(a.levels.flip, null);
  assert.deepEqual(a.missing, { contracts: 2, openInterest: 1, volume: 1, greeks: 2, volatility: 2 });
  assert.match(a.curve.reason, /no volatility/);
});

test('without trades that have a side only the open-interest method is offered', () => {
  const a = analyse({ chain: syntheticChain(), source: plain, now: NOW, method: 'flow', flow: new Map([['x', 5]]) });
  assert.equal(a.method.used, 'oi'); assert.equal(a.method.flowAvailable, false); assert.equal(a.method.fallbackShare, 1);
  assert.match(a.method.reason, /no option trades with a buy or sell side/); assert.equal(a.flow.hasSide, false);
});

test('dealer flow: customer buys leave dealers short, and the fallback share is shown', () => {
  const c = one(), flow = applyPrints(new Map(), [{ key: 'k', side: 1, qty: 6 }, { key: 'k', side: 0, qty: 50 }]);
  assert.deepEqual(position(c, 'flow', flow), { size: -2, flowPart: -6, rest: 4 });     // -6 from flow, +4 left to open interest
  const a = analyse({ chain: chainOf([c]), source: { tradeSide: true }, now: NOW, method: 'flow', flow });
  assert.equal(a.method.used, 'flow'); near(a.method.fallbackShare, 0.4); near(a.totals.gex, -2 * 198.47627, 0.001);
  assert.equal(position(c, 'flow', new Map([['k', -99]])).size, -10, 'never more than the open interest');
});

test('max pain, walls and flip on small boards worked by hand', () => {
  const c = (right, strike, oi) => one({ key: right + strike, right, strike, oi });
  // paid at 90: put 100 x 10 x 5 = 50, put 110 x 20 x 2 = 40 -> 90; at 100: call 90 10x3 = 30 + put 110 10x2 = 20 -> 50; at 110: 60 + 40 = 100
  const board = [c('C', 90, 3), c('C', 100, 4), c('P', 100, 5), c('P', 110, 2)];
  assert.equal(maxPain(board), 100); assert.equal(maxPain([one({ oi: null })]), null);
  const a = analyse({ chain: chainOf([c('C', 110, 10), c('P', 90, 10)]), source: plain, now: NOW });
  assert.deepEqual([a.levels.callWall, a.levels.putWall], [110, 90]);
  assert.ok(a.levels.flip > 95 && a.levels.flip < 105); assert.equal(a.levels.strongest.length, 2);
});

test('expected move, at-the-money volatility, skew and 30-day volatility', () => {
  const list = [one({ bid: 7.9, ask: 8.1 }), one({ key: 'p', right: 'P', bid: 7.8, ask: 8 })], p = prepare(chainOf(list), NOW);
  near(expectedMove(p, 100, NOW).move, 0.85 * 15.9);
  near(expectedMove(prepare(chainOf([one()]), NOW), 100, NOW).move, 0.85 * 20 * Math.sqrt(2 / Math.PI), 1e-9);
  assert.equal(skew25(p), null, '25 delta is not covered, so there is no guess');
  const wide = prepare(syntheticChain({ days: [30] }), NOW);
  assert.ok(skew25(wide) < 0); near(atmIv(wide, 25000), 0.18, 1e-9); near(atmIv(wide, 25125), 0.177, 1e-4);
  const e = (d, atm) => ({ expiryMs: NOW + d * 86400e3, atmIv: atm });
  near(iv30([e(20, 0.2), e(40, 0.2)], NOW), 0.2, 1e-12); assert.equal(iv30([e(20, 0.2)], NOW), null);
});

test('volume changes have no side; a new contract is not counted as a trade', () => {
  const chain = chainOf([one({ vol: 30, last: 2 }), one({ key: 'new', vol: 9, last: 2 }), one({ key: 'nv', vol: null, last: 2 })]);
  const out = volumeChanges(new Map([['k', 25], ['nv', 3]]), chain);
  assert.deepEqual(out.map(x => [x.key, x.qty, x.premium, x.side]), [['k', 5, 1000, null]]);
});

test('delayed chain body: times, missing numbers and opening-settled expiries', () => {
  const o = (option, x = {}) => ({ option, bid: 0, ask: 1.5, iv: 0, open_interest: null, volume: 3, delta: 0.5, gamma: 0.01, last_trade_price: 0, last_trade_time: '2026-11-04T11:45:00', ...x });
  const c = parseCboe({ timestamp: '2026-11-04 17:00:00', data: { current_price: 100, options: [o('NDX261120C00100000'), o('NDXP261120P00100500', { open_interest: 7 }), o('BAD')] } });
  assert.equal(c.asOf, NOW); assert.equal(c.contracts.length, 2);
  const [am, pm] = c.contracts;
  assert.deepEqual([am.oi, am.bid, am.iv, am.last, am.am], [null, null, null, null, true]);
  assert.deepEqual([pm.oi, pm.strike, pm.am, pm.lastMs], [7, 100.5, false, Date.UTC(2026, 10, 4, 16, 45)]);
  assert.equal(am.expiryMs, Date.UTC(2026, 10, 20, 14, 30)); assert.equal(pm.expiryMs, Date.UTC(2026, 10, 20, 21, 0));
  assert.equal(analyse({ chain: c, source: plain, now: NOW }).expiries.length, 2, 'opening and closing settlement stay apart');
  assert.equal(zoneTime('America/New_York', 2026, 7, 1, 16, 0), Date.UTC(2026, 6, 1, 20)); assert.equal(parseCboe({ data: {} }), null);
});

test('Indian chain: multiplier 1, feed Greeks, zero pairs are missing', () => {
  const v = { status: 'ready', expiry: '2026-11-10', fetchedAt: NOW, spot: 100, rows: [{ strike: 100, ce: { oi: 650, gamma: 0.02, delta: 0.5 }, pe: { oi: 65, gamma: 0, delta: 0 } }] };
  const a = analyse({ chain: parseDhan(v), source: plain, now: NOW });
  near(a.totals.gex, 650 * 0.02 * 100 * 100 * 0.01); assert.equal(a.missing.greeks, 1); assert.equal(a.rows[0].putGex, null);
  assert.equal(a.totals.callVol, null); assert.equal(a.move, null); assert.equal(a.curve.points.length, 0);
});

const service = (over = {}) => new OptionsService({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'gravity-opt-')), now: () => NOW + 16 * 60000, tickOf: () => 0.25, priceAt: async () => 25250, ...over });
const ask = (s, kind, q) => s.answer(kind, new URLSearchParams(q));

test('fetching is off by default: nothing is requested', async () => {
  let calls = 0; const s = service({ fetchImpl: async () => { calls++; throw new Error('no'); } });
  const r = await ask(s, 'view', { symbol: 'NQ' });
  assert.equal(calls, 0); assert.equal(r.status, 'off'); assert.match(r.source.standIn, /stand in for options on the NQ future/);
  const on = service({ fetchEnabled: true, fetchImpl: async () => { calls++; return { ok: false, status: 503 }; } });
  assert.equal((await ask(on, 'view', { symbol: 'GC' })).status, 'unavailable'); assert.equal(calls, 1);
  await ask(on, 'view', { symbol: 'GC' }); assert.equal(calls, 1, 'waits before trying again');
  assert.equal((await ask(s, 'view', { symbol: 'constructor' })).status, 'unsupported');
});

test('every answer names its source, its age and what stands in; strikes move to the chart', async () => {
  const s = service(), st = s.state('NQ', 'NDX', STAND_INS.NQ.NDX);
  await s.ingest(st, syntheticChain());
  const v = await ask(s, 'view', { symbol: 'NQ', expiry: 'nearest', method: 'flow' });
  assert.equal(v.status, 'ready'); assert.equal(v.ageMs, 16 * 60000); assert.equal(v.source.delay, 'At least 15 minutes delayed'); near(v.ratio, 1.01);
  assert.equal(v.chosen.length, 1); assert.equal(v.method.used, 'oi'); assert.ok(v.rows.every(r => Number.isInteger(r.strike / 0.25)));
  const c = await ask(s, 'chain', { symbol: 'NQ', expiry: v.expiries[1].id });
  assert.equal(c.expiry, v.expiries[1].id); assert.equal(c.rows.length, 29); assert.ok(c.rows[0].call.delta > 0.9);
  const h = await ask(s, 'history', { symbol: 'NQ' });
  assert.equal(h.columns.length, 1); assert.equal(h.columns[0].method, 'oi'); assert.equal(h.days[0].date, '2026-11-04'); assert.equal(h.context.rank, null);
  const again = service({ dataDir: s.dataDir }); assert.equal(again.state('NQ', 'NDX', STAND_INS.NQ.NDX).days.length, 1);
});

test('without a chart price strikes are not guessed', async () => {
  const s = service({ priceAt: async () => null }); await s.ingest(s.state('NQ', 'NDX', STAND_INS.NQ.NDX), syntheticChain());
  const v = await ask(s, 'view', { symbol: 'NQ' });
  assert.equal(v.ratio, null); assert.equal(v.chartSpot, null); assert.equal((await ask(s, 'history', { symbol: 'NQ' })).columns.length, 0);
});

test('volatility rank needs 20 recorded days', () => {
  const days = Array.from({ length: 21 }, (_, i) => ({ iv30: 0.1 + i * 0.01, spot: 100 }));
  assert.equal(volatilityContext(days.slice(0, 19)).rank, null);
  const c = volatilityContext(days); near(c.rank, 100); assert.equal(c.realized20, 0); near(c.premium, 30, 1e-9);
});

test('the route is read-only and leaves other paths alone', async () => {
  const handle = createOptionsApi({ dataDir: null }), res = () => ({ writeHead(c) { this.code = c; }, end(b) { this.body = b; } });
  assert.equal(await handle({ method: 'GET' }, res(), new URL('http://x/api/options')), false);
  const r = res(); assert.equal(await handle({ method: 'POST' }, r, new URL('http://x/api/opt/view')), true); assert.equal(r.code, 405);
});
