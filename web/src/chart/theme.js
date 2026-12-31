// Canvas colours (spec/UI-SPEC.md, spec/tokens.json). Keep in sync with the CSS tokens in styles/app.css.
// Supports 10 built-in themes (default dark & light preserved pixel-for-pixel), saved custom themes,
// live editor preview, and synchronous per-chart colour overrides.
import {
  DARK_DEFAULT,
  LIGHT_DEFAULT,
  BUILTIN_THEMES,
  BUILTIN_BY_ID,
  CSS_TOKEN_KEYS,
} from '../ui/themes/palettes.js';
import { themeStore, isCustomThemeId, resolveCustomTheme } from '../ui/themes/store.js';
import { relativeLuminance } from '../ui/themes/color-math.js';

const DARK = DARK_DEFAULT;
const LIGHT = LIGHT_DEFAULT;

export const T = { ...DARK };
export const THEMES = Object.freeze(
  Object.fromEntries(BUILTIN_THEMES.map(t => [t.id, t.canvas]))
);
export const THEME_META = Object.freeze(
  Object.fromEntries(BUILTIN_THEMES.map(({ id, label, mode, description, colorBlindSafe, highContrast, isDefault }) => [
    id,
    Object.freeze({ id, label, mode, description, colorBlindSafe, highContrast, isDefault, builtIn: true }),
  ]))
);

let activeId = 'dark';
let revision = 1;
let previewSeq = 0;
const listeners = new Set();

export const activeThemeId = () => activeId;
export const themeRevision = () => revision;
export function bumpThemeRevision() {
  revision += 1;
  return revision;
}
export function subscribeTheme(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Return all available themes: built-ins first, followed by saved custom themes. */
export function listThemes(storeInst = themeStore) {
  const custom = storeInst.list().map(resolveCustomTheme);
  return [...BUILTIN_THEMES, ...custom];
}

/** Resolve a theme ID (built-in or saved custom) or draft object to a full definition. Falls back to dark. */
export function getThemeDefinition(value, storeInst = themeStore) {
  if (value && typeof value === 'object') {
    if (value.canvas && value.css && value.mode) return value;
    return resolveCustomTheme(value);
  }
  if (typeof value === 'string') {
    if (Object.hasOwn(BUILTIN_BY_ID, value)) return BUILTIN_BY_ID[value];
    if (isCustomThemeId(value)) {
      const saved = storeInst.get(value);
      if (saved) return resolveCustomTheme(saved);
    }
  }
  return BUILTIN_BY_ID.dark;
}

function syncRootDom(root, def, isInlineCustom) {
  if (!root) return;
  if (root.dataset) {
    root.dataset.theme = def.id;
    root.dataset.themeMode = def.mode;
  }
  if (root.style) {
    root.style.colorScheme = def.mode;
    const canSet = typeof root.style.setProperty === 'function';
    const canRemove = typeof root.style.removeProperty === 'function';
    if (isInlineCustom) {
      if (canSet && def.css) {
        for (const key of CSS_TOKEN_KEYS) {
          if (def.css[key] !== undefined) root.style.setProperty(key, def.css[key]);
        }
      }
    } else if (canRemove) {
      for (const key of CSS_TOKEN_KEYS) root.style.removeProperty(key);
    }
  }
}

function emitTheme(id, def) {
  for (const fn of [...listeners]) {
    try { fn(id, def); } catch { /* ignore listener errors */ }
  }
}

/**
 * Activate a built-in theme ID ('dark', 'light', 'deep-harbor', ...), a saved custom theme ID,
 * or fall back to 'dark' for unknown values. Default 'dark' and 'light' stay pixel-for-pixel identical.
 */
export function applyTheme(value, root = globalThis.document?.documentElement, storeInst = themeStore) {
  const def = getThemeDefinition(value, storeInst);
  Object.assign(T, def.canvas);
  activeId = def.id;
  revision += 1;
  syncRootDom(root, def, !def.builtIn);
  emitTheme(def.id, def);
  return def.id;
}

/**
 * Apply a live preview of an unsaved draft (or theme ID) without mutating stored settings.
 * Stamps a unique canvas name so indicators recompute immediately on syncTheme().
 */
export function previewTheme(draftOrId, root = globalThis.document?.documentElement, storeInst = themeStore) {
  const def = getThemeDefinition(draftOrId, storeInst);
  const previewCanvas = def.builtIn ? def.canvas : { ...def.canvas, name: `__preview@${++previewSeq}` };
  Object.assign(T, previewCanvas);
  revision += 1;
  syncRootDom(root, def, !def.builtIn);
  emitTheme(def.id, def);
  return def;
}

/** True when the active theme is a light-canvas theme (default 'light', new light built-ins, or light custom). */
export function isLightTheme() {
  if (T.bg === LIGHT.bg) return true;
  if (T.bg === DARK.bg) return false;
  const meta = Object.hasOwn(BUILTIN_BY_ID, T.name) ? BUILTIN_BY_ID[T.name] : null;
  if (meta) return meta.mode === 'light';
  const lum = relativeLuminance(T.bg);
  return Number.isFinite(lum) && lum > 0.35;
}

export const font = (px, w = 500) => `${w} ${px}px ${T.font}`;

// liquidity colour scale (tokens.json heatScale), alpha 0.7; 256 entries of [r,g,b,a]
export const HEAT_STOPS = [
  [0.0, [14, 10, 29]], [0.15, [47, 18, 73]], [0.3, [72, 22, 105]], [0.42, [70, 40, 118]], [0.5, [64, 68, 134]],
  [0.58, [53, 92, 137]], [0.66, [31, 119, 116]], [0.72, [29, 141, 116]], [0.8, [55, 166, 102]], [0.9, [201, 222, 32]], [1.0, [255, 255, 0]],
];
export const HEAT_LUT = (() => {
  const lut = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const v = i / 255;
    let k = 0; while (k < HEAT_STOPS.length - 2 && v > HEAT_STOPS[k + 1][0]) k++;
    const [a, ca] = HEAT_STOPS[k], [b, cb] = HEAT_STOPS[k + 1];
    const f = Math.min(1, Math.max(0, (v - a) / (b - a)));
    for (let c = 0; c < 3; c++) lut[i * 4 + c] = ca[c] + (cb[c] - ca[c]) * f;
    lut[i * 4 + 3] = Math.round(0.7 * 255);
  }
  return lut;
})();
export function heatColor(t, alpha = 0.7) {
  const i = Math.max(0, Math.min(255, Math.round(t * 255))) * 4;
  return `rgba(${HEAT_LUT[i]},${HEAT_LUT[i + 1]},${HEAT_LUT[i + 2]},${alpha})`;
}
