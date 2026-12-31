// Theme roles: an indicator colour can name a job ("the up colour") instead of a fixed value.
//
//   'theme:up'      the role's colour in the active theme
//   'theme:up/20'   the same at 20% opacity
//
// A role works as the default of a `color` or `color[]` input, and in any colour an indicator returns
// (plots, fills, levels, shapes). Inputs are resolved just before compute(), so lib/color.js alpha() keeps
// working on them. Returned colours are resolved while drawing. Any other string passes through untouched.
import { T, themeRevision } from './theme.js';
import { alpha, parseColor } from '../indicators/lib/color.js';

const KEYS = {
  up: 'up', down: 'down', accent: 'accent', text: 'text', muted: 'text2', warn: 'warn', zero: 'zero', bg: 'bg',
  line1: 'line1', line2: 'line2', line3: 'line3', line4: 'line4', line5: 'line5', line6: 'line6', line7: 'line7', line8: 'line8',
};
export const THEME_ROLES = Object.freeze(Object.keys(KEYS));
/** Used in turn for plots that name no colour at all. */
export const LINE_FALLBACK = ['line7', 'line1', 'line3', 'line2', 'line4', 'line5'].map(r => 'theme:' + r);

const PREFIX = 'theme:';
export const isRole = c => typeof c === 'string' && c.startsWith(PREFIX);
let cache = new Map(), cachedKey = '';

function resolveAgainst(c, palette) {
  const [name, pct] = c.slice(PREFIX.length).split('/');
  if (!Object.hasOwn(KEYS, name)) console.warn('[gravity] unknown theme role', c);
  const base = palette[Object.hasOwn(KEYS, name) ? KEYS[name] : 'text2'];
  const opacity = pct === undefined ? NaN : Number(pct);
  return Number.isFinite(opacity) ? alpha(base, opacity) : base;
}

/**
 * A role string becomes a concrete colour of the active theme (or supplied palette);
 * everything else is returned as it came. Cache invalidates on every theme switch,
 * live preview update, or per-chart override.
 */
export function resolveColor(c, palette = T) {
  if (!isRole(c)) return c;
  if (palette !== T) return resolveAgainst(c, palette);
  const key = `${T.name}:${themeRevision()}`;
  if (cachedKey !== key) { cache = new Map(); cachedKey = key; }
  let out = cache.get(c);
  if (out === undefined) {
    out = resolveAgainst(c, T);
    cache.set(c, out);
  }
  return out;
}

const SHAPE_COLORS = ['color', 'stroke', 'background', 'textColor', 'accent'];
/** The same shape with its colours resolved; copied only when it uses a role. */
export function resolveShape(s, palette = T) {
  let out = s;
  for (const k of SHAPE_COLORS) if (isRole(s[k])) { if (out === s) out = { ...s }; out[k] = resolveColor(s[k], palette); }
  return out;
}

export const isColorInput = i => i.type === 'color' || i.type === 'color[]';
/** Inputs for compute(): every declared colour input made concrete. The given object is not changed. */
export function resolveInputColors(def, inputs, palette = T) {
  let out = inputs;
  for (const i of def.inputs || []) {
    if (!isColorInput(i)) continue;
    if (out === inputs) out = { ...inputs };
    const v = inputs[i.name];
    out[i.name] = Array.isArray(v) ? v.map(x => resolveColor(x, palette)) : resolveColor(v, palette);
  }
  return out;
}

/** Readable text on a filled colour, whatever the theme. */
export function inkOn(c, palette = T) {
  const rgb = parseColor(resolveColor(c, palette)) || [200, 200, 200];
  return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2] > 140 ? '#121214' : '#ffffff';
}

const hex2 = n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
/** #rrggbb for a colour field. Opacity is dropped here; withOpacityOf() puts it back on a new pick. */
export function toHexColor(c, fallback = '#808080', palette = T) {
  const rgb = parseColor(resolveColor(c, palette));
  return rgb ? '#' + rgb.slice(0, 3).map(hex2).join('') : fallback;
}
export function withOpacityOf(hex, previous, palette = T) {
  const rgb = parseColor(resolveColor(previous, palette));
  return rgb && rgb[3] < 1 ? alpha(hex, rgb[3] * 100) : hex;
}
