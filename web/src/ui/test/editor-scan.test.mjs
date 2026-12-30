import test from 'node:test';
import assert from 'node:assert/strict';
import { scan, instrument, hints, highlight } from '../editor/scan.js';
const lines = code => scan(code).starts.map(s => s.line);
const run = (code, seen = []) => new Function('$line', '"use strict";' + code)(n => seen.push(n));

const CODE = `const a = [1, 2, 3].map(x => { const y = x * 2; return y; })
let s = 0
for (let i = 0; i < 3; i++) { s += a[i]; }
if (s > 5)
  s += 1
else
  s -= 1
const o = { k: 1, f() { return 4; }, g: () => ({ z: 2 }) }, t = \`v\${o.k + [1].map(q => { return q; })[0]}}\`
function add(p) {
  switch (p) { case 1: s += 10; break; default: s += 20 }
  return p
}
class C { m() { return /[/;{]/.test('{') ? 1 : 0; } }
add(1); add(2)
do { s++ } while (s < 3)
label: for (const k of a) { if (k === 4) continue label; s += k / 2 / 1 }
const w = s
  + 1
return [s, w, t, o.g().z, new C().m()]`;
test('timer calls do not change what a script computes', () => { const seen = []; assert.deepEqual(run(instrument(CODE), seen), run(CODE)); assert.ok(seen.includes(3) && seen.includes(10) && seen.includes(11) && !seen.includes(5) && !seen.includes(18)); assert.equal(scan(CODE).error, null); });
test('statements start where a statement can start, and nowhere else', () => {
  assert.deepEqual(lines('a()\nb()'), [1, 2]); assert.deepEqual(lines('x = a\n+ b\n(c)'), [1]); assert.deepEqual(lines('if (a)\nb();\nelse\nc();\nd()'), [1, 5]); assert.deepEqual(lines('return {\na: 1,\nb: { c: 2 }\n}'), [1]);
  assert.deepEqual(lines('const f = async function () {\nx()\n}\ny()'), [1, 2, 4]); assert.deepEqual(lines('async function f() {\nx()\n} y()'), [1, 2, 3]); assert.deepEqual(lines('foo(function () {\na()\n}, 1)'), [1, 2]);
});
test('unclosed brackets and strings name their line', () => { for (const [code, line] of [['a(\nb', 1], ['a)', 1], ['x\n[(]', 2], ['\n"abc\n', 2], ['`a${b', 1], ['/* x', 1]]) assert.equal(scan(code).error?.line, line, code); });
test('hints look at code only', () => {
  assert.deepEqual(hints('// bars[i + 1]\nconst s = "Math.random";\nx = close[i + 1];\nv.sort();\nif (a = 1) {}\nif (b === NaN || c <= 2) {}\nv.sort((a, b) => a - b); close[i - 1]').map(h => h.line), [3, 4, 5, 6]);
});
test('coloured source keeps every character and escapes markup', () => { const code = 'const x = "<img onerror=1>" // <b>&\n1 < 2'; const html = highlight(code); assert.doesNotMatch(html, /<(?!\/?span)/); assert.equal(html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'), code); });
