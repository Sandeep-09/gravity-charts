import test from 'node:test';
import assert from 'node:assert/strict';
import { chosenColors, mergeInputs, packInputs, applySnapshot, takeSnapshot } from '../indicator-inputs.js';
import { LEGACY_COLOR_DEFAULTS } from '../legacy-color-defaults.js';
import { INDICATORS } from '../../indicators/index.js';

// RSI once its default has moved to theme roles
const def = { id: 'rsi', inputs: [{ name: 'colors', type: 'color[]', default: ['theme:line4', 'theme:line2', 'theme:up', 'theme:down'] }, { name: 'period', type: 'number', default: 14 }] };
const defaults = { colors: def.inputs[0].default, period: 14 };
const load = (saved, legacy) => { const own = chosenColors(def, saved, { legacy }); return { own, inputs: mergeInputs(def, defaults, saved, own) }; };

test('an old layout with the old default colours follows the theme', () => {
  const r = load({ colors: ['#D6A2E8', '#e0a064', '#A7BE94', '#AF6870'], period: 21 }, true);
  assert.deepEqual(r.own, {}); assert.deepEqual(r.inputs, { colors: defaults.colors, period: 21 });
});
test('a colour the user chose in an old layout is kept exactly, one by one', () => {
  const r = load({ colors: ['#D6A2E8', '#ABCdef', '#A7BE94', 'rgba(1,2,3,.4)'] }, true);
  assert.deepEqual(r.inputs.colors, ['theme:line4', '#ABCdef', 'theme:up', 'rgba(1,2,3,.4)']);
  const saved = packInputs(def, r.inputs, r.own);
  assert.deepEqual(saved.colors, [null, '#ABCdef', null, 'rgba(1,2,3,.4)']);
  assert.deepEqual(load(JSON.parse(JSON.stringify(saved)), false).inputs, r.inputs);
});
test('in a new layout, choosing the exact old default is still a choice', () => {
  assert.deepEqual(load({ colors: ['#D6A2E8', null, null, null] }, false).inputs.colors[0], '#D6A2E8');
});
test('unchosen colours are not stored; other settings and extra keys are', () => {
  assert.deepEqual(packInputs(def, { ...defaults, _tpoViewVersion: 2 }, {}), { period: 14, _tpoViewVersion: 2 });
});
test('the frozen list names every colour input that has a fixed default today', () => {
  for (const d of Object.values(INDICATORS)) for (const i of d.inputs) {
    if (i.type !== 'color' && i.type !== 'color[]') continue;
    if ([i.default].flat().some(c => !c.startsWith('theme:'))) assert.ok(LEGACY_COLOR_DEFAULTS[d.id]?.[i.name], `${d.id}.${i.name}`);
  }
});
test('snapshots carry declared settings only and ignore what no longer fits', () => {
  const d = { id: 'x', inputs: [{ name: 'mode', type: 'select', default: 'A', options: ['A', 'B'] }, { name: 'min', type: 'number', default: 5, perSymbol: true }, { name: 'c', type: 'color', default: 'theme:up' }] };
  const base = { mode: 'A', min: 5, c: 'theme:up' };
  assert.deepEqual(takeSnapshot(d, { mode: 'B', min: 9, c: '#111111', _x: 1 }, { c: '#111111' }, [60]), { inputs: { mode: 'B', c: '#111111' }, tfs: [60] });
  assert.deepEqual(applySnapshot(d, base, { inputs: { mode: 'gone', min: 99, c: 7, other: 1 } }, { min: 30 }), { inputs: { ...base, min: 30 }, own: {} });
});
