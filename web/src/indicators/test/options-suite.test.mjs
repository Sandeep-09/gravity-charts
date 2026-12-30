import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { NOW, syntheticChain } from '../../../../server/test/options-fixture.js';
import { OptionsService } from '../../../../server/src/options/index.js';
import { STAND_INS } from '../../../../server/src/options/sources.js';
import { applyTheme } from '../../chart/theme.js';
import { resolveInputColors } from '../../chart/theme-roles.js';
import { drawBoard } from '../../ui/options/draw.js';
import { optionInputs } from '../../ui/options/client.js';
import { optionSuite } from '../options-suite.js';

const MIN = 60000, bars = Array.from({ length: 120 }, (_, i) => ({ t: NOW - (119 - i) * MIN, o: 25250, h: 25255, l: 25245, c: 25250, v: 10 }));
const json = x => JSON.parse(JSON.stringify(x));
async function world({ side = false, drop = {}, days = 0 } = {}) {
  const clock = { t: NOW - 10 * MIN }, source = { ...STAND_INS.NQ.NDX, tradeSide: side };
  const s = new OptionsService({ dataDir: null, now: () => clock.t, tickOf: () => 0.25, priceAt: async () => 25250, sources: { NQ: { NDX: source } } }), st = s.state('NQ', 'NDX', source);
  st.days = Array.from({ length: days }, (_, i) => ({ date: new Date(NOW - (days - i) * 86400000).toISOString().slice(0, 10), spot: 25000 + (i % 5) * 60, iv30: 0.15 + (i % 7) * 0.01, skew: -4, gex: 1e8 * (i % 3 - 1) }));
  for (const [k, volume] of [[0, 1], [1, 1.5], [2, 2.2]]) { clock.t = NOW - 10 * MIN + k * 5 * MIN; const c = syntheticChain({ now: clock.t, volume, drop }); if (side) c.prints = c.contracts.filter((_, i) => i % 5 === k).map((x, i) => ({ t: clock.t, key: x.key, qty: 40, px: 50, side: i % 3 ? 1 : -1 })); await s.ingest(st, c); }
  clock.t = NOW;
  const ask = (kind, method) => s.answer(kind, new URLSearchParams({ symbol: 'NQ', method })).then(json);
  return { optView: await ask('view', 'oi'), optFlow: await ask('view', 'flow'), optHistory: await ask('history', 'oi') };
}
const run = (def, data, over = {}) => def.compute({ bars, tz: 'UTC', inputs: { ...resolveInputColors(def, Object.fromEntries(def.inputs.map(i => [i.name, i.default]))), ...over }, ...data });
const drawn = r => !!r.board || r.plots.some(p => p.values.some(Number.isFinite));
function canvas() { const calls = { n: 0, bad: [], text: [] }; const check = (name, a) => { calls.n++; if (a.some(v => typeof v === 'number' && !Number.isFinite(v))) calls.bad.push(name); };
  return { calls, ctx: new Proxy({ measureText: s => ({ width: String(s).length * 6 }) }, { get: (t, k) => k in t ? t[k] : (...a) => { check(k, a); if (k === 'fillText') calls.text.push(String(a[0])); }, set: (t, k, v) => { if (/Style/.test(k)) assert.ok(typeof v === 'string' && v && !v.startsWith('theme:'), `${k}=${v}`); return true; } }) }; }
const host = { plotW: 900, spacing: 7, bars, xAtTime: t => 850 + (t - bars.at(-1).t) / MIN * 7, y: (p, v) => p.top + p.h / 2 - (v - 25250) / 10 };
const by = Object.fromEntries(optionSuite.map(d => [d.id, d]));

test('31 option indicators draw, and always name the source, its age and the stand-in', async () => {
  const data = await world({ side: true, days: 40 }); assert.equal(optionSuite.length, 31);
  for (const theme of ['dark', 'light']) { applyTheme(theme, null); for (const def of optionSuite) {
    const r = run(def, data); assert.ok(drawn(r), `${def.id}: ${JSON.stringify(r.reason)}`);
    assert.match(r.status, /Cboe delayed quotes/, def.id); assert.match(r.status, /At least 15 minutes delayed/, def.id); assert.match(r.status, /old\.?$/, def.id); assert.match(r.status, /Stand-in/, def.id);
    const c = canvas(); drawBoard(host, c.ctx, { top: 40, h: 260 }, r.board); assert.deepEqual(c.calls.bad, [], def.id); assert.ok(!r.board || c.calls.n > 5, def.id); assert.ok(!c.calls.text.some(t => /NaN|undefined|Infinity/.test(t)), def.id + c.calls.text);
  } }
  applyTheme('dark', null);
});

test('no data, data switched off and an unknown symbol each say so', () => {
  for (const def of optionSuite) for (const [v, kind] of [[null, 'loading'], [{ status: 'loading' }, 'loading'], [{ status: 'off', message: 'x' }, 'unavailable'], [{ status: 'unsupported' }, 'unavailable']]) { const r = run(def, { optView: v, optHistory: v }); assert.equal(r.reason.kind, kind, def.id); assert.ok(r.reason.text); assert.ok(!drawn(r)); }
});

test('without trade sides nothing claims bought or sold, and dealer flow is not offered', async () => {
  const data = await world(); const net = run(by.netFlow, data); assert.match(net.reason.text, /side/); assert.ok(!drawn(net));
  const tape = run(by.flowTape, data, { least: 0 }); assert.ok(tape.board.rows.every(r => r.cells[4].text === 'Not known')); assert.match(tape.status, /side is not known/);
  const g = run(by.gexProfile, { optView: data.optFlow }); assert.match(g.status, /Open-interest method, an assumption/); assert.match(g.board.note, /open-interest method/);
  assert.match(run(by.gexProfile, { optView: (await world({ side: true })).optFlow }).status, /Dealer flow, estimated; \d+% still from open interest/);
});

test('without volatility or Greeks the exposure studies stay empty instead of showing zero', async () => {
  const data = await world({ drop: { iv: null, bid: null, ask: null } });
  for (const id of ['gexProfile', 'gexCurve', 'greekExposure', 'expectedMove', 'oddsCloud', 'ivSmile', 'volatilitySurface', 'ivTermStructure', 'riskReversal', 'dealerPositioning', 'strikeMatrix']) { const r = run(by[id], data); assert.ok(!drawn(r), id); assert.ok(r.reason?.text, id); }
  assert.ok(drawn(run(by.strikeBreakdown, data)), 'open interest is still shown');
});

test('ranks wait for enough recorded days; strikes need a chart price', async () => {
  const data = await world({ days: 5 }); for (const id of ['ivRank', 'volatilityRegime', 'varianceRiskPremium']) assert.match(run(by[id], data).reason.text, /Not enough recorded days/);
  assert.match(run(by.gexProfile, { optView: { ...data.optView, ratio: null } }).reason.text, /cannot be placed/);
});

test('the request layer asks only this server and passes the settings on', () => {
  const urls = [], sources = { get: (k, url) => { urls.push(url); return { status: 'loading', value: null }; } };
  const r = optionInputs(sources, by.gexProfile, 'NQZ6', { expiry: 'Nearest', method: 'Dealer flow, estimated' });
  assert.equal(r.optView.status, 'loading'); assert.deepEqual(urls, ['/api/opt/view?symbol=NQZ6&expiry=nearest&method=flow']); assert.deepEqual(optionInputs(sources, { needs: ['bars'] }, 'NQ'), {});
});

test('option web code has no fixed colours and no outside address', () => {
  const root = new URL('../../', import.meta.url), files = [...fs.readdirSync(new URL('ui/options/', root)).filter(f => f.endsWith('.js')).map(f => 'ui/options/' + f), ...['shared', 'positions', 'activity', 'volatility', 'suite'].map(f => `indicators/options-${f}.js`)];
  for (const f of files) assert.doesNotMatch(fs.readFileSync(new URL(f, root), 'utf8'), /#[0-9a-f]{3,8}\b|rgba?\(|https?:\/\//i, f);
});
