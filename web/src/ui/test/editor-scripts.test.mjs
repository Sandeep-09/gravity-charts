import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.location ??= { protocol: 'http:', host: 'fixture' };
globalThis.WebSocket = class { close() {} send() {} };
globalThis.fetch = async () => Response.json([]);
for (const name of ['setTimeout', 'setInterval']) { const start = globalThis[name]; globalThis[name] = (...a) => start(...a).unref(); }
const { loadRegistry, registry } = await import('../../chart/indicators.js');
const { Scripts, TEMPLATES, cleanScript, parseScripts, exportScripts, fitResult } = await import('../editor/scripts.js');
const { Sandbox } = await import('../editor/sandbox.js');
const { openWorker } = await import('./editor-worker.mjs');
await loadRegistry();
const bar = (i, c = 100 + i % 5) => ({ t: i * 60000, o: c, h: c + 1, l: c - 1, c, v: 5, bv: 3, sv: 2 }), BARS = Array.from({ length: 80 }, (_, i) => bar(i));
const memory = () => { const d = {}; return { get: (k, x) => (d[k] ? JSON.parse(d[k]) : x), set: (k, v) => { d[k] = JSON.stringify(v); return true; } }; };

test('every template runs without warnings or look-ahead', async t => {
  const b = new Sandbox({ open: openWorker, limits: { run: 30000, check: 30000, start: 30000 } }); t.after(() => b.close()); const { cleanResult } = await import('../editor/sandbox.js');
  for (const x of TEMPLATES) { const job = { code: x.code, kind: x.kind, bars: BARS, inputs: {}, tick: .25 }, r = cleanResult((await b.run(job)).result, BARS); assert.deepEqual(r.warnings, [], x.name); assert.ok(r.result.plots.length || r.account, x.name); assert.deepEqual((await b.run({ ...job, task: 'check' })).result.found, [], x.name); }
});
test('a run fits older or newer chart data, but never a chart that has gone back', () => {
  const run = { count: 3, firstT: BARS[10].t, lastT: BARS[12].t, lastV: 5, result: { plots: [{ values: Float64Array.of(1, 2, 3) }], shapes: [{ i: 1 }], levels: [] } }, fit = (a, b) => { const r = fitResult(run, BARS.slice(a, b)); return r && [...r.plots[0].values].map(v => (Number.isNaN(v) ? null : v)).concat(r.shapes[0].i); };
  assert.deepEqual(fit(10, 13), [1, 2, 3, 1]); assert.deepEqual(fit(9, 14), [null, 1, 2, 3, null, 2]); assert.equal(fit(10, 12), null); assert.equal(fit(11, 14), null); assert.equal(fitResult(run, [...BARS.slice(10, 12), { ...BARS[12], v: 4 }]), null, 'the same bar with less volume is an earlier moment'); assert.equal(fitResult(null, BARS), null);
});
test('a script on a chart: one run at a time, errors shown, endless ones not started again', async t => {
  let calls = 0, answer; const fake = { run: job => { calls++; return answer(job); }, close() {}, stop() {} }, s = new Scripts({ storage: memory(), sandbox: () => fake }); let redraw = 0;
  const x = s.create({ name: 'A', code: 'plot("a", close)' }), def = registry()['user_' + x.id]; s.app = { charts: [{ inds: { list: [{ id: def.id }], recompute() { redraw++; }, remove() {} }, legend: { render() {} }, layout() {}, invalidate() {} }] };
  const ctx = n => ({ bars: BARS.slice(0, n), inputs: {}, symbol: 'X', chartTf: 60, tick: 1 }), settle = () => new Promise(r => setImmediate(() => setImmediate(r)));
  answer = async job => ({ ms: 1, result: { plots: [{ title: 'a', values: Float64Array.from(job.bars, b => b.c) }] } });
  assert.equal(def.compute(ctx(50)).reason.kind, 'loading'); def.compute(ctx(51)); assert.equal(calls, 1); await settle(); assert.equal(redraw, 1); const r = def.compute(ctx(50)); assert.equal(r.plots[0].values[49], BARS[49].c); def.compute(ctx(50)); assert.equal(calls, 1);
  assert.equal(def.compute(ctx(40)).reason.kind, 'loading', 'after going back nothing from later bars is shown');
  s.save(x.id, { code: 'for(;;);' }); answer = async () => { throw new Error('Stopped after 2 seconds.'); }; def.compute(ctx(50)); await settle(); assert.match(def.compute(ctx(60)).reason.detail, /Stopped/); assert.equal(calls, 2);
  s.remove(x.id); assert.equal(registry()[def.id], undefined);
});
test('files: exported scripts come back, foreign ones are refused, ids never clash', () => {
  const s = new Scripts({ storage: memory(), sandbox: () => ({ close() {}, stop() {} }) }), a = s.create({ name: 'A', code: '1', pane: 'own' }), [b] = parseScripts(exportScripts(s.list)); assert.deepEqual([b.name, b.code, b.pane], ['A', '1', 'own']); assert.notEqual(b.id, a.id);
  for (const bad of ['x', '{}', '[]', '[{"code":5}]']) assert.throws(() => parseScripts(bad), /script/); assert.equal(cleanScript({ code: 'x'.repeat(100001) }), null); assert.deepEqual(cleanScript({ code: '1', id: '../x', kind: 'evil', pane: 1, inputs: [{ name: '__proto__', type: 'number' }] }).inputs, []);
  assert.throws(() => new Scripts({ storage: { get: (k, d) => d, set: () => false } }).create({ code: '1' }), /could not store/);
});
