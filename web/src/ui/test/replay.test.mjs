// The replay clock against the real chart, indicator host and every indicator in the library: two histories that are
// equal up to the clock and very different afterwards must give exactly the same picture.
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.location ??= { protocol: 'http:', host: 'fixture' };
globalThis.WebSocket = class { close() {} send() {} };
const saved = new Map();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: k => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) } });
for (const name of ['setTimeout', 'setInterval']) { const start = globalThis[name]; globalThis[name] = (...a) => start(...a).unref(); }

const T0 = Date.UTC(2026, 9, 5, 22), MIN = 60000, CUT = 2600; // two CME sessions; the clock stands in the second, 43 h 20 min in
let world = 0, asked = [];
/** One print a second. Worlds 1 and 2 differ from minute CUT on. */
function price(i) { const m = i / 60; const base = 100 + Math.round(8 * Math.sin(m / 9) + 5 * Math.sin(m / 2.3)) * .25; return m < CUT ? base : world === 1 ? base + 40 + (i % 9) : base - 60 - (i % 7); }
function print(i) { return [T0 + i * 1000, price(i), 1 + (i * 7) % 5 + (i % 300 === 0 ? 80 : 0) + (i / 60 >= CUT ? 200 * world : 0), i % 3 ? 1 : -1, i, i]; }
const TOTAL = 60 * 2700, PRINTS = {};
const prints = () => PRINTS[world] ||= Array.from({ length: TOTAL }, (_, i) => print(i));
function makeBars(tf, from, to, limit = 5000) {
  const out = new Map();
  for (let i = Math.max(0, Math.ceil((from - T0) / 1000)); i < TOTAL && T0 + i * 1000 <= to; i++) {
    const [ts, p, v, side] = prints()[i], t = tf >= 86400 ? T0 + Math.floor((ts - T0) / 86400000) * 86400000 : T0 + Math.floor((ts - T0) / tf / 1000) * tf * 1000;
    let b = out.get(t); if (!b) out.set(t, b = { t, o: p, h: p, l: p, c: p, v: 0, bv: 0, sv: 0, n: 0, prices: new Map() });
    b.h = Math.max(b.h, p); b.l = Math.min(b.l, p); b.c = p; b.v += v; b[side > 0 ? 'bv' : 'sv'] += v; b.n++;
    const e = b.prices.get(p * 4) || [0, 0]; e[side > 0 ? 1 : 0] += v; b.prices.set(p * 4, e);
  }
  return [...out.values()].slice(-limit).map(({ prices, ...b }) => ({ ...b, fp: [...prices].sort((a, c) => a[0] - c[0]).map(([p, e]) => [p, ...e]) }));
}
// Answers like the server: whole bars, and for heatmaps whole columns, even when `to` falls inside them.
function answer(path, q) {
  const from = q.from ? +q.from : -Infinity, to = q.to ? +q.to : Infinity, tf = +q.tf;
  asked.push([path, to]);
  if (path === 'bars') { const end = Number.isFinite(to) ? T0 + (Math.floor((to - T0) / tf / 1000) + 1) * tf * 1000 - 1 : Infinity; return { symbol: q.symbol, bars: makeBars(tf, from, tf >= 86400 ? Infinity : end, +q.limit) }; }
  const rows = prints().filter(t => t[0] >= from && t[0] <= to);
  if (path === 'trades') return { trades: rows.slice(0, +q.limit) };
  if (path === 'bigtrades') return { trades: rows.filter(t => t[2] >= q.min).map(t => [t[0], t[1], t[2], t[3], 1, 0]) };
  if (path === 'profile') { const at = new Map(); let total = 0; for (const t of rows) { const e = at.get(t[1] * 4) || [0, 0]; e[t[3] > 0 ? 1 : 0] += t[2]; total += t[2]; at.set(t[1] * 4, e); } const list = [...at].sort((a, b) => a[0] - b[0]).map(([p, e]) => [p, ...e]); return { rows: list, poc: list[0]?.[0], vah: list.at(-1)?.[0], val: list[0]?.[0], total }; }
  if (path === 'heatmap') { const res = Math.max(1000, +q.res), cols = []; for (let t = Math.ceil(from / res) * res; t <= to && t < T0 + TOTAL * 1000; t += res) { const i = (t + res - T0) / 1000 - 1, p = Math.round(price(i) * 4), s = i / 60 >= CUT ? 900 * world : 5; cols.push({ t, b: [[p - 1, s], [p - 2, 3]], a: [[p + 1, s + 1], [p + 2, 4]] }); } return { res, cols }; }
  if (path === 'lvn') return { zones: [{ lo: 98, hi: 99, from: T0 + 60 * MIN }, { lo: 97, hi: 98, from: T0 + 250 * MIN }], scans: 9 };
  throw new Error('unexpected ' + path);
}
globalThis.fetch = async url => { const u = new URL(url, 'http://x'); if (!u.pathname.startsWith('/api/')) throw new Error('outside request'); if (u.pathname === '/api/symbols') return Response.json([]); return Response.json(answer(u.pathname.slice(5), Object.fromEntries(u.searchParams))); };
const api = async (path, q) => answer(path, q);

const { Chart } = await import('../../chart/chart.js');
const { IndicatorSet, loadRegistry, registry, defaultInputsFor } = await import('../../chart/indicators.js');
const { HeatLayer } = await import('../../chart/heatmap.js');
const { LvnLayer } = await import('../../chart/lvn-layer.js');
const { SessionProfileLayer } = await import('../../chart/session-profile-layer.js');
const { SessionProfiles } = await import('../../data/session-profile.js');
const { pushBook, pushHeat } = await import('../../indicators/parity-live.js');
const { Series, hub } = await import('../../data/hub.js');
const { Emitter } = await import('../../util.js');
const { ReplayEngine, ReplayHeat } = await import('../replay.js');
await loadRegistry();
HeatLayer.prototype.build = function (r) { this.built = r.cols; this.img = {}; }; // no canvas here: record what would be painted

const settle = async (n = 40) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
function chart(t, ids = [], minutes = 300) {
  saved.clear();
  const real = Object.assign(new Emitter(), { hub, root: 'NQ', tf: 60, tfms: MIN, ready: true, hasMore: false, bars: makeBars(60, T0, T0 + minutes * MIN - 1), sym: { tick: .25 }, released: 0, release() { this.released++; }, loadMore: async () => {} });
  Series.prototype.computeCVD.call(real, 0);
  const sym = Object.assign(new Emitter(), { root: 'NQ', meta: { symbol: 'NQZ6', root: 'NQ', tick: .25, decimals: 2, pointValue: 20, lastPrice: 7777 }, bigMin: 50, tape: [print(TOTAL - 1)], big: [], book: { ts: Date.now(), bids: [[1, 7777]], asks: [[2, 7777]] }, lastPrice: 7777, lastTs: Date.now(), ensureTape() {}, fullTape: () => [print(TOTAL - 1)], loadBig() {} });
  const ch = Object.assign(Object.create(Chart.prototype), new Emitter(), { s: { root: 'NQ', tf: 60, type: 'candles', studyInputs: {}, studyHidden: {}, indicators: [] }, panes: [], ro: 5, spacing: 3, W: 1080, H: 600, series: real, sym, offs: [], app: {},
    layout() {}, invalidate() {}, updateLoading() {}, legend: { render() {}, update() {}, updateThrottled() {} } });
  ch.heat = new HeatLayer(ch); ch.lvnLayer = new LvnLayer(() => {}); ch.sessionProfile = new SessionProfileLayer(new SessionProfiles(), () => {});
  ch.inds = new IndicatorSet(ch); t.after(() => ch.inds.close());
  ch.attach = () => { for (const f of ch.offs) f(); ch.offs = []; ch.series.release(); ch.series = real; ch.sym = sym; ch.inds.recompute(); };
  ch.inds.list = ids.map((id, i) => ({ uid: i, id, def: registry()[id], inputs: defaultInputsFor(id), own: {}, tfs: null, visible: true }));
  const app = { active: ch, tz: 'UTC', dock: { panels: new Map() } }, engine = new ReplayEngine(app, { api }); app.replay = engine; t.after(() => engine.active && engine.stop());
  t.mock.method(hub, 'getSeries', () => ({ release() {} }));
  return { ch, engine, real, sym, app };
}
const plain = v => JSON.stringify(v, (k, x) => x instanceof Map ? [...x] : ArrayBuffer.isView(x) ? [...x].map(String) : typeof x === 'number' && !Number.isFinite(x) ? String(x) : typeof x === 'function' ? undefined : x);

test('no indicator changes when only the future is different', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: T0 + 2800 * MIN });
  const ids = Object.keys(registry()); assert.ok(ids.length > 60);
  const run = async w => {
    world = w; asked = [];
    // the live bridge holds today's book: it belongs to the future of the replay
    pushBook({ symbol: 'NQZ6', ts: T0 + 2610 * MIN + w, bids: [[400, 1000 * w]], asks: [[401, 500 * w]] }); pushHeat({ symbol: 'NQZ6', t: T0 + (2610 + w) * MIN, b: [[400, 1000 * w]], a: [[401, 9]] });
    const { ch, engine } = chart(t, ids, 2700); ch.inds.recompute(); await settle(); // live first, so anything cached from the whole day would show
    engine.start(ch, CUT - 1); await settle(); ch.inds.recompute(); await settle();
    assert.equal(engine.cutoff, T0 + CUT * MIN); assert.equal(ch.bars.length, CUT); assert.equal(ch.sym.lastPrice, ch.bars.at(-1).c);
    const out = { bars: plain(ch.bars), tape: plain(ch.sym.fullTape()), big: plain(ch.sym.big), book: plain(ch.sym.book) };
    for (const x of ch.inds.list) { assert.equal(x.error, null, x.id + ': ' + x.error); out[x.id] = plain(x.result); }
    engine.stop(); return out;
  };
  const a = await run(1), b = await run(2);
  const drawn = ids.filter(id => /"values":\["?[^\]]*\d/.test(a[id]) || /"(shapes|profiles)":\[\{/.test(a[id])); const live = ids.filter(id => !registry()[id].needs?.some(n => n === 'optView' || n === 'optHistory'));
  assert.ok(drawn.length > live.length * .7, `only ${drawn.length} of ${live.length} drew something`);
  for (const id of ids) if (!live.includes(id)) assert.match(a[id], /replay/i, `${id} must say that today's option chain is not used`);
  assert.deepEqual(Object.keys(a).filter(k => a[k] !== b[k]), []); assert.doesNotMatch(a.book, /7777/);
  // the check itself must be able to fail: live, the same two worlds differ
  world = 1; const x = chart(t, ['sma'], 2700); x.ch.inds.recompute(); const one = plain(x.ch.inds.list[0].result); world = 2; const y = chart(t, ['sma'], 2700); y.ch.inds.recompute(); assert.notEqual(one, plain(y.ch.inds.list[0].result));
});

test('going back takes away what was seen, also in the middle of a bar', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: T0 + 400 * MIN }); world = 1;
  const { ch, engine } = chart(t, ['sma', 'vwap', Object.values(registry()).find(d => d.needs?.includes('trades')).id]); engine.start(ch, 150); engine.setResolution(10); await settle();
  engine.seek(T0 + 151 * MIN + 25000); await settle(); engine.seek(T0 + 151 * MIN + 25000); // 25 s in: two finished 10 s parts
  const open = ch.bars.at(-1), known = Array.from({ length: 20 }, (_, i) => print(151 * 60 + i)); assert.equal(ch.bars.length, 152);
  assert.equal(open.v, known.reduce((s, p) => s + p[2], 0)); assert.equal(open.c, known.at(-1)[1]); assert.equal(open.h, Math.max(...known.map(p => p[1])));
  const early = plain([ch.bars, ch.inds.list.map(x => x.result)]);
  engine.seekIndex(260); await settle(); assert.equal(ch.bars.length, 261); engine.seek(T0 + 151 * MIN + 25000); await settle(); ch.inds.recompute();
  assert.equal(plain([ch.bars, ch.inds.list.map(x => x.result)]), early);
  assert.ok(ch.sym.fullTape().every(p => p[0] < engine.cutoff)); assert.ok(ch.sym.tape.length);
});

test('heatmap, zones and session profile end at the clock', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: T0 + 400 * MIN }); world = 1; const { ch, engine } = chart(t); engine.start(ch, 99); // clock: minute 100
  assert.ok(ch.heat instanceof ReplayHeat); const at = m => T0 + m * MIN;
  ch.heat.build({ res: 30000, cols: [98, 99, 99.5, 100, 101].map(m => ({ t: at(m) })) }, { res: 30000, to: at(110) }); assert.deepEqual(ch.heat.built.map(c => (c.t - T0) / MIN), [98, 99, 99.5]);
  engine.step(1); assert.deepEqual(ch.heat.built.map(c => (c.t - T0) / MIN), [98, 99, 99.5, 100]);
  ch.lvnLayer.update({ ts: at(100), meta: ch.sym.meta, tf: 60, on: true }); await settle(); assert.equal(ch.lvnLayer.zones().length, 1); engine.seekIndex(255); await settle();
  ch.lvnLayer.update({ ts: at(255), meta: ch.sym.meta, tf: 60, on: true }); await settle(); assert.equal(ch.lvnLayer.zones().length, 2);
  engine.seekIndex(99); asked = []; ch.sessionProfile.update({ ts: at(99), meta: ch.sym.meta, tf: 60, svpOn: true }); await settle(); assert.deepEqual(asked.filter(a => a[0] === 'profile'), [['profile', at(100) - 1]]);
});

test('panels get the replayed symbol, and everything is put back afterwards', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: T0 + 400 * MIN }); world = 1; const { ch, engine, real, sym, app } = chart(t, ['sma']), before = { heat: ch.heat, store: ch.sessionProfile.store };
  const roots = [], panel = { id: 'tape', root: 'NQ', sym, setRoot(r) { this.sym = app.replay.symFor(r) || sym; roots.push(this.sym === sym ? 'live' : 'replay'); } }; app.dock.panels.set('tape', panel);
  engine.start(ch, 50); assert.equal(panel.sym, engine.sym); assert.equal(engine.symFor('GC'), undefined);
  engine.step(1); assert.deepEqual(roots, ['replay'], 'a step forward keeps the panel'); engine.step(-1); assert.deepEqual(roots, ['replay', 'replay']);
  engine.stop(); assert.equal(roots.at(-1), 'live'); assert.equal(engine.active, false); assert.equal(ch.series, real); assert.equal(ch.bars.length, 300); assert.equal(real.released, 1);
  assert.equal(ch.heat, before.heat); assert.equal(ch.sessionProfile.store, before.store); assert.ok(!Object.hasOwn(ch.inds, 'compute')); assert.ok(!Object.hasOwn(ch.lvnLayer, 'zones')); assert.equal(ch.inds.sources.closed, false);
});

test('a panel opened during replay gets prints and book without another step', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: T0 + 400 * MIN }); world = 1; const { ch, engine } = chart(t); engine.start(ch, 100); await settle(); assert.equal(engine.sym.tape.length, 0);
  engine.sym.on('trades', () => {}); engine.sym.on('book', () => {}); await settle(); assert.ok(engine.sym.tape.length); assert.ok(engine.sym.book.ts < engine.cutoff);
});

test('play, end of data, jump and practice trades', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: T0 + 400 * MIN }); world = 1; const { ch, engine } = chart(t); engine.start(ch, 100); engine.setSpeed(2);
  engine.play(); t.mock.timers.tick(500); t.mock.timers.tick(500); assert.equal(ch.bars.length, 103); engine.pause(); t.mock.timers.tick(5000); assert.equal(ch.bars.length, 103);
  const f = engine.trade(1, 2); assert.equal(f.price, ch.bars.at(-1).c); engine.step(1); assert.equal(engine.account.position, 2); engine.step(-1); assert.equal(engine.account.position, 2); engine.step(-1); assert.equal(engine.account.position, 0, 'the clock went back before the order');
  await engine.jump(T0 + 30.5 * MIN); assert.equal(ch.bars.length, 31); await engine.jump(T0 - 999 * MIN); assert.equal(ch.bars.length, 1); assert.match(engine.message, /no bars that old/);
  engine.seekIndex(1e9); assert.equal(ch.bars.length, 300); engine.play(); assert.equal(engine.playing, false); assert.match(engine.message, /newest/);
});
