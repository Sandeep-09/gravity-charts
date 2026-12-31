// The runtime and the time limits against a real worker thread. The browser's own walls (origin and content
// policy) are tested in the browser by web/dev/demo/sandbox.html.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Sandbox, cleanResult } from '../editor/sandbox.js';
import { openWorker } from './editor-worker.mjs';
import { runtime } from '../editor/runtime.js';
import { instrument } from '../editor/scan.js';

const BARS = Array.from({ length: 60 }, (_, i) => { const c = 100 + (i * 7) % 11; return { t: i * 60000, o: c - 1, h: c + 2, l: c - 2, c, v: 10 + i, bv: 6, sv: 4 + i }; });
const box = (t, limits) => { const b = new Sandbox({ open: openWorker, limits: { run: 20000, check: 30000, profile: 30000, start: 30000, ...limits } }); t.after(() => b.close()); return b; };
const exec = async (b, code, more) => cleanResult((await b.run({ code, bars: BARS, tick: 1, symbol: 'X', tf: 60, inputs: {}, ...more })).result, BARS);

test('helpers give hand-worked values', async t => {
  const b = box(t), one = [1, 2, 3, 4, 5].map((c, i) => ({ t: i, o: c, h: c + 1, l: c - 1, c, v: 1, bv: 1, sv: 0 }));
  const r = (await b.run({ bars: one, code: `const v=[sma(close,3),ema(close,3),wma(close,2),stdev(close,2),highest(close,2),lowest(close,2),change(close,2),sum(close,2),rsi(close,2),atr(2),crossOver(close,3),series(i=>i*2),rma([NaN,1,2,3,5],2)];v.forEach((x,i)=>plot('p'+i,x))` })).result.plots.map(p => Object.values(p.values).map(v => (v == null || Number.isNaN(v) ? null : +v.toFixed(4))));
  assert.deepEqual(r, [[null, null, 2, 3, 4], [null, null, 2, 3, 4], [null, 1.6667, 2.6667, 3.6667, 4.6667], [null, .5, .5, .5, .5], [null, 2, 3, 4, 5], [null, 1, 2, 3, 4], [null, null, 2, 2, 2], [null, 3, 5, 7, 9], [null, null, 100, 100, 100], [null, 2, 2, 2, 2], [0, 0, 0, 1, 0], [0, 2, 4, 6, 8], [null, null, 1.5, 2.25, 3.625]]);
});
test('no way out: every known route to a worker feature is gone', async t => {
  const b = box(t), probes = ['fetch', 'XMLHttpRequest', 'WebSocket', 'indexedDB', 'caches', 'importScripts', 'navigator', 'setTimeout', 'postMessage', 'addEventListener', 'self', 'WebAssembly', 'performance', 'onmessage', 'localStorage', 'document', 'window', 'process', 'require'];
  const code = `const G = (function(){}).constructor('return globalThis')(), names = ${JSON.stringify(probes)}; const found = names.filter(n => G[n] !== undefined || (0, eval)('typeof ' + n) !== 'undefined'); log(found); log(typeof this); log(typeof (async()=>{}).constructor('return globalThis.fetch')); log([].constructor.constructor('return typeof fetch')()); log(names.filter(n => { for (let o = G; o; o = Object.getPrototypeOf(o)) if (o[n]) return true; })); plot('a', close)`;
  assert.deepEqual((await exec(b, code)).logs, ['[]', 'undefined', 'function', 'undefined', '[]']);
});
test('features are removed from the whole prototype chain, and one that stays is reported', () => {
  const root = { addEventListener() {} }, mid = Object.create(root, { postMessage: { value() {}, configurable: true }, fetch: { value() {}, configurable: false, writable: true } }), scope = Object.create(mid), sent = []; Object.assign(scope, { performance, indexedDB: 1, Array });
  Object.setPrototypeOf(root, null); runtime(scope, { postMessage: m => sent.push(m) }); assert.deepEqual([scope.addEventListener, scope.postMessage, scope.fetch, scope.indexedDB, scope.performance, scope.Array], [undefined, undefined, undefined, undefined, undefined, Array]); assert.deepEqual(sent, [{ ready: true, left: [] }]);
  const stuck = Object.create(null, { fetch: { value: {} }, performance: { value: performance, configurable: true } }); runtime(stuck, { postMessage: m => sent.push(m) }); assert.deepEqual(sent[1].left, ['fetch']);
});
test('a script cannot answer for another run or forge fields', () => {
  const r = cleanResult({ plots: [{ title: { x: 1 }, values: new Float64Array(60).fill(1), color: 'red;background:url(//x)', type: 'evil', width: 1e9 }, { title: 'short', values: new Float64Array(3) }, { values: 'no' }], marks: [{ i: 1e9, text: 'x' }, { i: 2, text: '<b>', color: 'up' }], inputs: [{ name: '__proto__', type: 'number', default: 1 }, { name: 'a', type: 'text' }], levels: [{ value: Infinity }], logs: [{}, 'ok'], result: 'x', status: '<img>' }, BARS);
  assert.equal(r.result.plots.length, 1); assert.deepEqual([r.result.plots[0].title, r.result.plots[0].color, r.result.plots[0].type, r.result.plots[0].width], ['Plot 1', 'theme:line1', 'line', 6]); assert.deepEqual(r.result.shapes.map(s => [s.i, s.color]), [[2, 'theme:up']]); assert.deepEqual([r.inputs, r.result.levels, r.logs], [[], [], ['', 'ok']]);
});
test('endless loops are stopped, also after the answer, and the next run works', async t => {
  const b = box(t, { run: 1500 });
  await assert.rejects(exec(b, 'while (true) {}'), /Stopped after 1.5 seconds/); assert.deepEqual((await exec(b, 'plot("a", close); log(1)')).logs, ['1']);
  await exec(b, 'const f = () => Promise.resolve().then(f); f(); plot("a", close)').catch(() => {}); await assert.rejects(exec(b, 'plot("a", close)'), /Stopped/); assert.equal((await exec(b, 'plot("a", close)')).result.plots.length, 1);
  await assert.rejects(exec(b, 'const f = () => f() + f(); f()')); await assert.rejects(exec(b, 'for (let i = 0; ; i++) log(i)'), /Stopped/);
});
test('errors name the line; syntax errors do not stop the sandbox', async t => {
  const b = box(t); await assert.rejects(exec(b, 'const a = 1;\n\nnope();'), e => /nope is not defined/.test(e.message) && e.line === 3); await assert.rejects(exec(b, 'const = 3'), /Unexpected/); await assert.rejects(exec(b, '}); globalThis.x = 1; (() => {'), e => !!e.message); await assert.rejects(exec(b, 'sma(close, 0)'), /whole number/); await assert.rejects(exec(b, 'onBar(() => {})'), /strategy/);
});
test('inputs are declared by the script, limited and passed back in', async t => {
  const b = box(t), code = `const n = input('Length', 5, { min: 2, max: 50 }), s = input('Side', 'a', { options: ['a', 'b'] }), on = input('On', true); log(n, s, on); plot('x', close)`;
  const r = await exec(b, code); assert.deepEqual(r.logs, ['5 a true']); assert.deepEqual(r.inputs.map(i => [i.name, i.type, i.default]), [['Length', 'number', 5], ['Side', 'select', 'a'], ['On', 'boolean', true]]);
  assert.deepEqual((await exec(b, code, { inputs: { Length: 900, Side: 'zzz', On: false } })).logs, ['50 a false']);
});
test('the check finds look-ahead, repainting and random values, and passes honest code', async t => {
  const b = box(t), check = async code => (await b.run({ task: 'check', code, bars: BARS, inputs: {} })).result;
  assert.deepEqual((await check('plot("a", sma(close, 5)); plot("r", rsi(close, 5)); mark(3, "x")')).found, []);
  assert.equal((await check('plot("next", close.map((c, i) => close[i + 1]))')).found[0].kind, 'later'); assert.equal((await check('const m = Math.max(...volume); plot("share", close.map(c => c / m))')).found[0].kind, 'later');
  assert.equal((await check('plot("last", close.map((c, i) => i === close.length - 1 ? 1 : 0))')).found[0].title, 'last'); assert.equal((await check('plot("r", close.map(() => Math.random()))')).found[0].kind, 'random');
});
test('the line timer finds the slow line', async t => {
  const b = box(t), code = 'let s = 0;\nfor (let i = 0; i < 200; i++) {\n  s += 1;\n  for (let k = 0; k < 2000; k++) s += Math.sqrt(k);\n}\nplot("s", close)', { result } = await b.run({ task: 'profile', code, timed: instrument(code), bars: BARS, inputs: {} });
  const slow = [...result.lines].sort((x, y) => y.ms - x.ms)[0]; assert.equal(slow.line, 4); assert.equal(result.lines.find(l => l.line === 3).hits, 200);
});
