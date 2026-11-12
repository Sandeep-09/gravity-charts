import test from 'node:test';
import assert from 'node:assert/strict';
import { validateIndicatorExtension, indicatorDefinition } from '../extensions.js';

const field = name => ({ op: 'field', name });
const constant = value => ({ op: 'constant', value });
const pkg = (expression, extra = {}) => ({ schemaVersion: 1, id: 'my_average', name: 'My average', kind: 'indicator', position: 'overlay', inputs: [], plots: [{ id: 'main', title: 'Average', type: 'line', color: '#d97757', expression }], ...extra });
const bars = [2, 4, 6, 8, 10].map((c, i) => ({ t: i * 60000, o: c - 1, h: c + 1, l: c - 2, c, v: 10 * (i + 1), bv: i + 2, sv: 1 }));
const series = (expression, ctx = {}, extra = {}) => Array.from(indicatorDefinition(pkg(expression, extra)).compute({ bars, ...ctx }).plots[0].values);

test('a generated SMA package uses full-window warmup and the chart input', () => {
  const p = pkg({ op: 'sma', source: field('close'), period: { op: 'input', name: 'length' } }, { inputs: [{ name: 'length', label: 'Length', type: 'number', default: 3, min: 1, max: 20 }] });
  const def = indicatorDefinition(p);
  assert.equal(def.group, 'My indicators');
  assert.deepEqual(Array.from(def.compute({ bars }).plots[0].values), [NaN, NaN, 4, 6, 8]);
  assert.deepEqual(Array.from(def.compute({ bars, inputs: { length: 2 } }).plots[0].values), [NaN, 3, 5, 7, 9]);
});

test('EMA, RSI, sum and extremes return known answers', () => {
  assert.deepEqual(series({ op: 'ema', source: field('close'), period: 3 }), [NaN, NaN, 4, 6, 8]);
  assert.deepEqual(series({ op: 'rsi', source: field('close'), period: 2 }), [NaN, NaN, 100, 100, 100]);
  assert.deepEqual(series({ op: 'sum', source: field('volume'), period: 2 }), [NaN, 30, 50, 70, 90]);
  assert.deepEqual(series({ op: 'highest', source: field('high'), period: 2 }), [NaN, 5, 7, 9, 11]);
  assert.deepEqual(series({ op: 'lowest', source: field('low'), period: 2 }), [NaN, 0, 2, 4, 6]);
});

test('arithmetic can combine series, constants, and rolling operations', () => {
  const expression = { op: 'div', left: { op: 'sub', left: field('high'), right: field('low') }, right: constant(2) };
  assert.deepEqual(series(expression), [1.5, 1.5, 1.5, 1.5, 1.5]);
  assert.deepEqual(series({ op: 'abs', source: { op: 'sub', left: constant(0), right: field('delta') } }), [1, 2, 3, 4, 5]);
});

test('missing flow stays a gap and division by zero never fabricates a value', () => {
  assert.deepEqual(series(field('delta'), { bars: [{ bv: 1, sv: 1, flowCoverage: 'unavailable' }, { v: 10 }, { bv: 3, sv: 1 }] }), [NaN, NaN, 2]);
  assert.deepEqual(series({ op: 'div', left: field('close'), right: constant(0) }), [NaN, NaN, NaN, NaN, NaN]);
  const result = indicatorDefinition(pkg(field('close'))).compute({ bars: [{ c: null }, { c: Infinity }, {}] });
  assert.deepEqual(Array.from(result.plots[0].values), [NaN, NaN, NaN]);
  assert.match(result.status, /sufficient input/);
});

test('a missing input uses its default, while finite values respect bounds', () => {
  const extra = { inputs: [{ name: 'length', type: 'number', default: 2, min: 1, max: 3 }] };
  const expression = { op: 'sma', source: field('close'), period: { op: 'input', name: 'length' } };
  assert.deepEqual(series(expression, { inputs: { length: NaN } }, extra), [NaN, 3, 5, 7, 9]);
  assert.deepEqual(series(expression, { inputs: { length: 100000 } }, extra), [NaN, NaN, 4, 6, 8]);
});

test('normalization drops executable/unknown properties and detaches the original', () => {
  const input = pkg(field('close'), { compute: 'fetch("https://bad.invalid")' });
  input.plots[0].onClick = 'window.alert(1)';
  const clean = validateIndicatorExtension(input);
  assert.equal(clean.compute, undefined);
  assert.equal(clean.plots[0].onClick, undefined);
  input.plots[0].expression.name = 'volume';
  assert.equal(clean.plots[0].expression.name, 'close');
  assert.doesNotThrow(() => JSON.stringify(clean));
});

test('executable AST operations, unknown fields/inputs, and dynamic periods are rejected', () => {
  for (const ast of [{ op: 'eval', source: 'globalThis' }, field('constructor'), { op: 'input', name: 'missing' }, { op: 'sma', source: field('close'), period: field('volume') }]) {
    assert.throws(() => validateIndicatorExtension(pkg(ast)), /Indicator package:/);
  }
});

test('malformed metadata, style injection, and duplicate identifiers are rejected', () => {
  for (const extra of [{ schemaVersion: 2 }, { id: 'constructor' }, { name: '<script>' }, { position: 'global' }, { inputs: [{ name: 'x', type: 'number', default: 0, min: 1 }] }]) assert.throws(() => validateIndicatorExtension(pkg(field('close'), extra)));
  const p = pkg(field('close'));
  p.plots[0].color = 'url(https://bad.invalid)';
  assert.throws(() => validateIndicatorExtension(p), /hex color/);
  p.plots[0].color = '#ffffff'; p.plots.push(p.plots[0]);
  assert.throws(() => validateIndicatorExtension(p), /duplicate plot/);
});

test('periods, expression size, cycles, and bar memory have bounded work', () => {
  assert.throws(() => validateIndicatorExtension(pkg({ op: 'sma', source: field('close'), period: 10001 })), /period/);
  let ast = field('close');
  for (let i = 0; i < 20; i++) ast = { op: 'abs', source: ast };
  assert.throws(() => validateIndicatorExtension(pkg(ast)), /depth limit/);
  const cycle = { op: 'abs' }; cycle.source = cycle;
  assert.throws(() => validateIndicatorExtension(pkg(cycle)), /cyclic/);
  assert.throws(() => indicatorDefinition(pkg(field('close'))).compute({ bars: new Array(50001) }), /bar history/);
  assert.deepEqual(series(field('close'), { bars: [] }), []);
});
