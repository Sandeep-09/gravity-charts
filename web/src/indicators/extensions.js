// Declarative indicator packages. Agents supply data, never JavaScript: this interpreter
// is shared by the browser and the job runner so the same validation runs in both places.
import { sma, ema, sum, highest, lowest, nan } from './lib/math.js';
import { rsiSeries } from './oscillators.js';

const FIELDS = { open: 'o', high: 'h', low: 'l', close: 'c', volume: 'v' };
const BINARY = new Set(['add', 'sub', 'mul', 'div', 'min', 'max']);
const ROLLING = { sma, ema, rsi: rsiSeries, sum, highest, lowest };
const ID = /^[a-z][a-z0-9_-]{0,63}$/;
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_NODES = 256, MAX_DEPTH = 16, MAX_BARS = 50000, MAX_PERIOD = 10000;

const fail = message => { throw new Error('Indicator package: ' + message); };
function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail(label + ' must be an object');
}
function string(value, label, max = 100) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f<>]/.test(value)) fail(label + ' must be plain text of 1–' + max + ' characters');
  return value.trim();
}
function id(value, label) {
  if (typeof value !== 'string' || !ID.test(value) || RESERVED.has(value)) fail(label + ' must be a lowercase identifier');
  return value;
}
function number(value, label) {
  if (!Number.isFinite(value) || Math.abs(value) > 1e12) fail(label + ' must be a finite number between -1e12 and 1e12');
  return value;
}

/** Throws on invalid input; returns a fresh JSON-only normalized package on success. */
export function validateIndicatorExtension(manifest) {
  object(manifest, 'manifest');
  if (manifest.schemaVersion !== 1 || manifest.kind !== 'indicator') fail('schemaVersion 1 and kind indicator are required');
  const out = { schemaVersion: 1, id: id(manifest.id, 'id'), name: string(manifest.name, 'name'), kind: 'indicator' };
  if (!['overlay', 'pane'].includes(manifest.position)) fail('position must be overlay or pane');
  out.position = manifest.position;
  if (manifest.description != null) out.description = string(manifest.description, 'description', 500);
  const inputs = manifest.inputs ?? [];
  if (!Array.isArray(inputs) || inputs.length > 16) fail('inputs must contain at most 16 numeric inputs');
  const inputNames = new Set();
  out.inputs = inputs.map((input, i) => {
    object(input, 'input ' + i);
    const name = id(input.name, 'input name');
    if (inputNames.has(name)) fail('duplicate input ' + name);
    inputNames.add(name);
    if (input.type !== 'number') fail('only numeric inputs are supported');
    const clean = { name, label: string(input.label ?? name, 'input label'), type: 'number', default: number(input.default, 'input default') };
    if (input.min != null) clean.min = number(input.min, 'input min');
    if (input.max != null) clean.max = number(input.max, 'input max');
    if (clean.min != null && clean.max != null && clean.min > clean.max) fail('input min exceeds max');
    if ((clean.min != null && clean.default < clean.min) || (clean.max != null && clean.default > clean.max)) fail('input default is outside its bounds');
    return clean;
  });
  let nodes = 0;
  const visiting = new Set();
  function expression(node, depth = 0) {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) fail('expression exceeds the node or depth limit');
    object(node, 'expression');
    if (visiting.has(node)) fail('cyclic expressions are not allowed');
    visiting.add(node);
    let clean;
    if (node.op === 'field') {
      if (!Object.hasOwn(FIELDS, node.name) && node.name !== 'delta') fail('unknown field ' + node.name);
      clean = { op: 'field', name: node.name };
    } else if (node.op === 'constant') clean = { op: 'constant', value: number(node.value, 'constant') };
    else if (node.op === 'input') {
      if (!inputNames.has(node.name)) fail('unknown input ' + node.name);
      clean = { op: 'input', name: node.name };
    } else if (BINARY.has(node.op)) {
      clean = { op: node.op, left: expression(node.left, depth + 1), right: expression(node.right, depth + 1) };
    } else if (node.op === 'abs') clean = { op: 'abs', source: expression(node.source, depth + 1) };
    else if (Object.hasOwn(ROLLING, node.op)) {
      let period;
      if (typeof node.period === 'number') {
        if (!Number.isInteger(node.period) || node.period < 1 || node.period > MAX_PERIOD) fail('period must be an integer from 1 to ' + MAX_PERIOD);
        period = node.period;
      } else {
        if (!node.period || !['input', 'constant'].includes(node.period.op)) fail('period must be a number, input, or constant');
        period = expression(node.period, depth + 1);
        const value = period.op === 'input' ? out.inputs.find(i => i.name === period.name).default : period.value;
        if (!Number.isInteger(value) || value < 1 || value > MAX_PERIOD) fail('default period must be an integer from 1 to ' + MAX_PERIOD);
      }
      clean = { op: node.op, source: expression(node.source, depth + 1), period };
    } else fail('unknown operation ' + node.op);
    visiting.delete(node);
    return clean;
  }
  if (!Array.isArray(manifest.plots) || !manifest.plots.length || manifest.plots.length > 8) fail('plots must contain 1–8 plots');
  const plotNames = new Set();
  out.plots = manifest.plots.map(plot => {
    object(plot, 'plot');
    const name = id(plot.id, 'plot id');
    if (plotNames.has(name)) fail('duplicate plot ' + name);
    plotNames.add(name);
    if (!['line', 'histogram', 'area', 'step'].includes(plot.type)) fail('unknown plot type');
    if (typeof plot.color !== 'string' || !/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(plot.color)) fail('plot color must be a six or eight digit hex color');
    return { id: name, title: string(plot.title ?? name, 'plot title'), type: plot.type, color: plot.color, expression: expression(plot.expression) };
  });
  return out;
}

/** Convert a validated package into Gravity's existing indicator definition interface. */
export function indicatorDefinition(manifest) {
  const pkg = validateIndicatorExtension(manifest);
  return {
    id: pkg.id, title: pkg.name, group: 'My indicators', position: pkg.position,
    description: pkg.description || 'A custom indicator built with your selected agent.',
    needs: ['bars'], inputs: pkg.inputs, custom: true,
    compute({ bars = [], inputs = {} } = {}) {
      if (!Array.isArray(bars) || bars.length > MAX_BARS) fail('bar history exceeds ' + MAX_BARS);
      const n = bars.length;
      const values = Object.create(null);
      for (const input of pkg.inputs) {
        let v = inputs[input.name];
        if (!Number.isFinite(v)) v = input.default;
        if (input.min != null) v = Math.max(input.min, v);
        if (input.max != null) v = Math.min(input.max, v);
        values[input.name] = v;
      }
      const periodOf = p => Math.max(1, Math.min(MAX_PERIOD, Math.round(typeof p === 'number' ? p : p.op === 'constant' ? p.value : values[p.name])));
      function evaluate(node) {
        if (node.op === 'constant' || node.op === 'input') return new Float64Array(n).fill(node.op === 'constant' ? node.value : values[node.name]);
        if (node.op === 'field') return Float64Array.from(bars, b => {
          const v = node.name === 'delta'
            ? b?.flowCoverage === 'unavailable' || !Number.isFinite(b?.bv) || !Number.isFinite(b?.sv) ? NaN : b.bv - b.sv
            : b?.[FIELDS[node.name]];
          return Number.isFinite(v) ? v : NaN;
        });
        if (Object.hasOwn(ROLLING, node.op)) return ROLLING[node.op](evaluate(node.source), periodOf(node.period));
        const left = evaluate(node.op === 'abs' ? node.source : node.left);
        const right = node.op === 'abs' ? null : evaluate(node.right);
        const out = nan(n);
        for (let i = 0; i < n; i++) {
          const a = left[i], b = right?.[i];
          if (!Number.isFinite(a) || (right && !Number.isFinite(b))) continue;
          let v;
          switch (node.op) {
            case 'abs': v = Math.abs(a); break;
            case 'add': v = a + b; break;
            case 'sub': v = a - b; break;
            case 'mul': v = a * b; break;
            case 'div': v = b === 0 ? NaN : a / b; break;
            case 'min': v = Math.min(a, b); break;
            case 'max': v = Math.max(a, b); break;
          }
          if (Number.isFinite(v)) out[i] = v;
        }
        return out;
      }
      const plots = pkg.plots.map(p => ({ id: p.id, title: p.title, type: p.type, color: p.color, width: 1.5, values: evaluate(p.expression) }));
      return { plots, fills: [], levels: [], shapes: [], status: n && !plots.some(p => p.values.some(Number.isFinite)) ? 'Waiting for sufficient input data' : '' };
    },
  };
}
