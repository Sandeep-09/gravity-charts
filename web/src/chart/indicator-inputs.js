// How indicator settings are kept in a layout, a "my default" or a template.
//
// `inputs` holds the full set in use. `own` holds only the colours the user chose, by input name; in a list
// of colours, null means "follow the default". Only `own` colours are saved, so a colour nobody chose follows
// the indicator's default, and with it the theme.
//
// Layouts saved before SAVE_VERSION 2 stored every colour, chosen or not. There, a colour equal to the default
// of that time (legacy-color-defaults.js) or to today's default counts as not chosen. Anything else is the
// user's and is kept exactly as stored. In version 2 entries every stored colour is the user's, even one that
// happens to equal a default.
import { isColorInput } from './theme-roles.js';
import { LEGACY_COLOR_DEFAULTS } from './legacy-color-defaults.js';

export const SAVE_VERSION = 2;
export const DEFAULT_TEXT_MAX = 120;
export const SYMBOL_MAX = 24;
export const SYMBOL_PATTERN = /^[A-Z0-9&._-]*$/;

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.trim().toLowerCase() === b.trim().toLowerCase();
const isColor = c => typeof c === 'string' && c.trim() !== '';

/** Effective max length for a `text` input. */
export function textMaxLength(input) {
  const m = input?.maxLength;
  return typeof m === 'number' && Number.isFinite(m) && m >= 0 ? Math.floor(m) : DEFAULT_TEXT_MAX;
}

/** Effective max length for a `symbol` input, never exceeding SYMBOL_MAX (24). */
export function symbolMaxLength(input) {
  const m = input?.maxLength;
  if (typeof m === 'number' && Number.isFinite(m) && m >= 0) return Math.min(SYMBOL_MAX, Math.floor(m));
  return SYMBOL_MAX;
}

/** Validate a `text` input without silently truncating. */
export function validateText(input, raw) {
  if (typeof raw !== 'string') return { ok: false, value: '', error: 'Enter text.' };
  const max = textMaxLength(input);
  if (raw.length > max) return { ok: false, value: raw, error: `Use at most ${max} character${max === 1 ? '' : 's'}.` };
  if (input?.required && raw.trim().length === 0) return { ok: false, value: raw, error: 'This field is required.' };
  return { ok: true, value: raw, error: '' };
}

/** Validate a `symbol` input: trimmed, upper-cased, A-Z 0-9 & . _ - only, max 24 chars. */
export function validateSymbol(input, raw) {
  const max = symbolMaxLength(input);
  if (typeof raw !== 'string') return { ok: false, value: '', error: 'Enter a symbol.' };
  const value = raw.trim().toUpperCase();
  if (value.length > max) return { ok: false, value, error: `Use at most ${max} character${max === 1 ? '' : 's'}.` };
  if (!SYMBOL_PATTERN.test(value)) return { ok: false, value, error: 'Use letters, digits, &, ., _ or - only.' };
  if (input?.required && value.length === 0) return { ok: false, value, error: 'Enter a symbol.' };
  return { ok: true, value, error: '' };
}

/** The user's own colours in a saved `inputs` object. */
export function chosenColors(def, saved, { legacy = false } = {}) {
  const own = {}, was = legacy ? LEGACY_COLOR_DEFAULTS[def.id] || {} : {};
  for (const i of def.inputs || []) {
    if (!isColorInput(i)) continue;
    const v = saved?.[i.name];
    const unchosen = (c, old, now) => !isColor(c) || (legacy && (same(c, old) || same(c, now)));
    if (i.type === 'color') { if (!unchosen(v, was[i.name], i.default)) own[i.name] = v; continue; }
    if (!Array.isArray(v)) continue;
    const list = v.map((c, k) => (unchosen(c, was[i.name]?.[k], i.default?.[k]) ? null : c));
    if (list.some(c => c != null)) own[i.name] = list;
  }
  return own;
}

/** Defaults, then the saved values, then the user's own colours. Unknown extra keys are kept. */
export function mergeInputs(def, defaults, saved, own) {
  const out = { ...defaults, ...(saved || {}) };
  for (const i of def.inputs || []) {
    if (!isColorInput(i)) continue;
    const base = defaults[i.name], mine = own[i.name];
    if (i.type === 'color') out[i.name] = mine ?? base;
    else out[i.name] = Array.from({ length: Math.max(base?.length || 0, mine?.length || 0) }, (_, k) => mine?.[k] ?? base?.[k] ?? base?.[0]);
  }
  return out;
}

/** What to store: every plain input, and only the colours the user chose. */
export function packInputs(def, inputs, own) {
  const out = { ...inputs };
  for (const i of def.inputs || []) if (isColorInput(i)) { if (own[i.name] == null) delete out[i.name]; else out[i.name] = own[i.name]; }
  return out;
}

const valid = (i, v) => i.type === 'number' ? typeof v === 'number' && Number.isFinite(v)
  : i.type === 'boolean' ? typeof v === 'boolean'
  : i.type === 'text' ? validateText(i, v).ok
  : i.type === 'symbol' ? validateSymbol(i, v).ok
  : i.options ? i.options.includes(v) : v !== undefined;
/**
 * A "my default" or template laid over the current defaults. Values the indicator no longer declares, or that no
 * longer fit, are ignored. An input marked `perSymbol` keeps its `current` value.
 */
export function applySnapshot(def, defaults, snapshot, current = {}) {
  const plain = {};
  for (const i of def.inputs || []) {
    if (isColorInput(i)) continue;
    const v = snapshot?.inputs?.[i.name];
    if (i.perSymbol) { if (current[i.name] !== undefined) plain[i.name] = current[i.name]; }
    else if (i.type === 'symbol') { const checked = validateSymbol(i, v); if (checked.ok) plain[i.name] = checked.value; }
    else if (valid(i, v)) plain[i.name] = v;
  }
  const own = chosenColors(def, snapshot?.inputs);
  return { inputs: mergeInputs(def, defaults, plain, own), own };
}
/** The part of the settings worth reusing on another chart: declared inputs only. */
export function takeSnapshot(def, inputs, own, tfs) {
  const packed = packInputs(def, inputs, own), out = {};
  for (const i of def.inputs || []) if (!i.perSymbol && packed[i.name] !== undefined) out[i.name] = packed[i.name];
  return structuredClone(tfs ? { inputs: out, tfs } : { inputs: out });
}
