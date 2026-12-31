import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chosenColors, mergeInputs, packInputs, applySnapshot, takeSnapshot,
  DEFAULT_TEXT_MAX, SYMBOL_MAX, textMaxLength, symbolMaxLength, validateText, validateSymbol,
} from '../indicator-inputs.js';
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

test('textMaxLength and symbolMaxLength handle boundaries and cap symbols at 24', () => {
  assert.equal(SYMBOL_MAX, 24);
  assert.equal(textMaxLength({}), DEFAULT_TEXT_MAX);
  assert.equal(textMaxLength({ maxLength: 0 }), 0);
  assert.equal(textMaxLength({ maxLength: 12.9 }), 12);
  assert.equal(textMaxLength({ maxLength: -3 }), DEFAULT_TEXT_MAX);
  assert.equal(textMaxLength({ maxLength: NaN }), DEFAULT_TEXT_MAX);
  assert.equal(textMaxLength({ maxLength: Infinity }), DEFAULT_TEXT_MAX);
  assert.equal(textMaxLength({ maxLength: '10' }), DEFAULT_TEXT_MAX);

  assert.equal(symbolMaxLength({}), 24);
  assert.equal(symbolMaxLength({ maxLength: 0 }), 0);
  assert.equal(symbolMaxLength({ maxLength: 10 }), 10);
  assert.equal(symbolMaxLength({ maxLength: 24 }), 24);
  assert.equal(symbolMaxLength({ maxLength: 50 }), 24);
  assert.equal(symbolMaxLength({ maxLength: -1 }), 24);
});

test('validateText enforces maxLength, required, and allows free unicode and HTML characters', () => {
  assert.deepEqual(validateText({ maxLength: 0 }, ''), { ok: true, value: '', error: '' });
  assert.equal(validateText({ maxLength: 0 }, 'a').ok, false);
  assert.equal(validateText({ maxLength: 0 }, 'a').error, 'Use at most 0 characters.');
  assert.equal(validateText({ maxLength: 1 }, 'a').ok, true);
  assert.equal(validateText({ maxLength: 1 }, 'ab').error, 'Use at most 1 character.');
  assert.equal(validateText({ maxLength: 5 }, '12345').ok, true);
  const over = validateText({ maxLength: 5 }, '123456');
  assert.equal(over.ok, false);
  assert.equal(over.value, '123456');
  assert.equal(over.error, 'Use at most 5 characters.');
  const html = '<img src=x onerror="alert(\'1\')"> & café';
  assert.deepEqual(validateText({ maxLength: 60 }, html), { ok: true, value: html, error: '' });
  assert.equal(validateText({}, 123).ok, false);
  assert.equal(validateText({}, null).ok, false);
  assert.equal(validateText({ required: true }, '   ').ok, false);
  assert.equal(validateText({ required: true }, 'ok').ok, true);
});

test('validateSymbol upper-cases, enforces allowed characters and 24-char max', () => {
  assert.deepEqual(validateSymbol({}, ''), { ok: true, value: '', error: '' });
  assert.equal(validateSymbol({ required: true }, '').ok, false);
  assert.equal(validateSymbol({ required: true }, '   ').ok, false);
  assert.deepEqual(validateSymbol({}, '  m&m.ns  '), { ok: true, value: 'M&M.NS', error: '' });
  assert.deepEqual(validateSymbol({}, 'nifty_fut-1'), { ok: true, value: 'NIFTY_FUT-1', error: '' });
  assert.deepEqual(validateSymbol({}, 'l&t'), { ok: true, value: 'L&T', error: '' });

  const len24 = 'A'.repeat(24);
  assert.deepEqual(validateSymbol({}, len24), { ok: true, value: len24, error: '' });
  assert.deepEqual(validateSymbol({}, `  ${len24}  `), { ok: true, value: len24, error: '' });
  assert.equal(validateSymbol({}, 'A'.repeat(25)).ok, false);
  assert.equal(validateSymbol({}, 'A'.repeat(25)).error, 'Use at most 24 characters.');
  assert.equal(validateSymbol({ maxLength: 99 }, 'A'.repeat(25)).ok, false);
  assert.equal(validateSymbol({ maxLength: 6 }, 'ABCDEFG').error, 'Use at most 6 characters.');

  for (const bad of ['NIFTY 50', 'BAD$SYM', 'NQ/Z6', 'A!', '<b>', '"X"', "'Y'", 'CAFÉ', 'A\nB']) {
    const r = validateSymbol({}, bad);
    assert.equal(r.ok, false, `expected reject for ${JSON.stringify(bad)}`);
    assert.equal(r.error, 'Use letters, digits, &, ., _ or - only.');
  }
  assert.equal(validateSymbol({}, 42).ok, false);
  assert.equal(validateSymbol({}, null).ok, false);
});

test('applySnapshot and takeSnapshot validate text and symbol without changing existing types', () => {
  const d = {
    id: 'cmp',
    inputs: [
      { name: 'sym', type: 'symbol', default: 'NIFTY' },
      { name: 'label', type: 'text', default: '', maxLength: 10 },
      { name: 'reqSym', type: 'symbol', default: 'NQ', required: true },
      { name: 'period', type: 'number', default: 14 },
      { name: 'show', type: 'boolean', default: true },
      { name: 'src', type: 'source', default: 'close', options: ['open', 'close'] },
      { name: 'c', type: 'color', default: 'theme:up' },
      { name: 'pinned', type: 'symbol', default: 'GC', perSymbol: true },
    ],
  };
  const base = { sym: 'NIFTY', label: '', reqSym: 'NQ', period: 14, show: true, src: 'close', c: 'theme:up', pinned: 'GC' };
  const snap = takeSnapshot(d, { ...base, sym: 'M&M', label: 'A & B', reqSym: 'ES', period: 21, show: false, src: 'open', c: '#223344', pinned: 'SI', extra: 1 }, { c: '#223344' }, [300]);
  assert.deepEqual(snap, { inputs: { sym: 'M&M', label: 'A & B', reqSym: 'ES', period: 21, show: false, src: 'open', c: '#223344' }, tfs: [300] });

  const applied = applySnapshot(d, base, { inputs: { sym: '  l&t-1  ', label: '<b>ok</b>', reqSym: '', period: 9, show: false, src: 'open', c: '#223344', pinned: 'CL' } }, { pinned: 'BANKNIFTY' });
  assert.deepEqual(applied, { inputs: { sym: 'L&T-1', label: '<b>ok</b>', reqSym: 'NQ', period: 9, show: false, src: 'open', c: '#223344', pinned: 'BANKNIFTY' }, own: { c: '#223344' } });

  const bad = applySnapshot(d, base, { inputs: { sym: 'BAD SYM', label: '12345678901', reqSym: 'A'.repeat(25), period: NaN, show: 'yes', src: 'hl2', c: 123 } });
  assert.deepEqual(bad, { inputs: base, own: {} });

  // Saved layout pack/merge round-trip keeps existing and new settings intact
  const saved = packInputs(d, { ...base, sym: 'NIFTY-I', label: 'Note', _legacy: 7 }, {});
  assert.deepEqual(saved, { sym: 'NIFTY-I', label: 'Note', reqSym: 'NQ', period: 14, show: true, src: 'close', pinned: 'GC', _legacy: 7 });
  assert.deepEqual(mergeInputs(d, base, saved, {}), { ...base, sym: 'NIFTY-I', label: 'Note', _legacy: 7 });
});
