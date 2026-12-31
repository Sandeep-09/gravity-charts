import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluate, formulaBars, formulaRoot, formulaTick, parseFormula } from '../formula.js';

const calc = (text, prices) => { const f = parseFormula(text); return evaluate(f.tree, f.symbols.map((s) => prices[s])); };
const P = { A: 12, B: 3, C: 2, 'EQ:M&M': 7, 'FUT:BAJAJ-AUTO': 5 };

test('order of operations', () => {
  const cases = { 'A/B': 4, 'A-B': 9, 'A+B': 15, 'A*B': 36, 'A-B-C': 7, 'A/B/C': 2, 'A+B*C': 18, '(A+B)*C': 30, '-A+B': -9, 'A--B': 15, 'A*-B': -36, '2*A-0.5*B': 22.5, '.5*(A+B)': 7.5, 'A-(B-C)': 11, 'a / b': 4 };
  for (const [text, want] of Object.entries(cases)) assert.equal(calc(text, P), want, text);
  assert.equal(calc('EQ:M&M + "FUT:BAJAJ-AUTO"', P), 12);
});

test('symbols with a sign: quotes always work, listed names win unquoted', () => {
  const known = ['NQ', 'EQ:SBIN', 'FUT:BAJAJ-AUTO', 'EQ:BAJAJ-AUTO'];
  const f = parseFormula('fut:bajaj-auto-eq:bajaj-auto', known);
  assert.deepEqual(f.symbols, ['FUT:BAJAJ-AUTO', 'EQ:BAJAJ-AUTO']);
  assert.equal(f.text, '"FUT:BAJAJ-AUTO"-"EQ:BAJAJ-AUTO"');
  assert.deepEqual(parseFormula(f.text).symbols, f.symbols, 'the stored text reads back without the list');
  assert.equal(formulaRoot(' nq / eq:sbin ', known), '=NQ/EQ:SBIN');
  assert.equal(parseFormula('=NQ/EQ:SBIN').text, 'NQ/EQ:SBIN');
  assert.throws(() => parseFormula('NQ/ES', known), /Unknown symbol ES/);
});

test('anything else is refused with a readable message', () => {
  for (const text of ['', '=', 'A', 'A*2', 'A/A', 'A/', '/A', 'A B', '(A+B', 'A+B)', 'A+"B', 'A+""', 'A**B', 'A%B', 'A^B', 'A[0]+B', 'A.b+B', 'A+B;', 'alert(1)+B', '`A`+B', 'A=B', '2A+B', '1e5*A+B', 'A,B', 'A'.repeat(300) + '+B',
    'A+B+C+D+E+F+G+H+I', '('.repeat(60) + 'A+B' + ')'.repeat(60), '-'.repeat(60) + 'A+B']) {
    assert.throws(() => parseFormula(text), (e) => e.name === 'Error' && e.constructor.name === 'FormulaError' && e.message.length > 8, text.slice(0, 30));
  }
  for (const file of ['formula.js', 'formula-series.js']) {
    const code = readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    assert.doesNotMatch(code, /\beval\s*\(|new Function|\bFunction\s*\(|import\s*\(/);
  }
});

const bar = (t, o, c) => ({ t, o, h: Math.max(o, c) + 1, l: Math.min(o, c) - 1, c });
test('bars exist only where every symbol has one', () => {
  const f = parseFormula('A/B');
  const a = [bar(1, 10, 20), bar(2, 20, 30), bar(3, 30, 40), bar(5, 50, 60)], b = [bar(1, 5, 5), bar(3, 10, 5), bar(4, 1, 1), bar(5, 0, 5)];
  const out = formulaBars(f.tree, [a, b]);
  assert.deepEqual(out.map((x) => [x.t, x.o, x.h, x.l, x.c]), [[1, 2, 4, 2, 4], [3, 3, 8, 3, 8]], 'no bar at 2 or 4, nor where the open divides by zero');
  assert.ok(out.every((x) => x.v === null && Number.isNaN(x.cvd) && x.flowCoverage === 'unavailable'));
  assert.deepEqual(formulaBars(f.tree, [a, b], 3).map((x) => x.t), [3]);
  assert.deepEqual(formulaBars(f.tree, [a, []]), []);
});

test('price steps show six significant digits', () => {
  assert.deepEqual([26000, 7.4123, 0.0123, 1e9, NaN].map((v) => formulaTick(v)), [{ tick: 0.1, decimals: 1 }, { tick: 0.00001, decimals: 5 }, { tick: 1e-7, decimals: 7 }, { tick: 1, decimals: 0 }, { tick: 0.0001, decimals: 4 }]);
});
