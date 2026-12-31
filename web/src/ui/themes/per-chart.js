// Per-chart colour overrides: resolve chart-specific tokens, wrap synchronous Canvas 2D
// painting / indicator compute with `withChartTheme()`, and scope DOM legend CSS vars to a chart cell.
import { T, getThemeDefinition, activeThemeId, bumpThemeRevision } from '../../chart/theme.js';
import { buildThemeTokens, PER_CHART_COLOR_KEYS } from './palettes.js';
import { sanitizeChartColors } from './store.js';

export const CHART_COLOR_KEYS = PER_CHART_COLOR_KEYS;

const CELL_CSS_VARS = Object.freeze([
  '--bg',
  '--axis-line',
  '--text',
  '--text-hi',
  '--text-muted',
  '--text-warm',
  '--text-warm-sub',
  '--text-warm-soft',
  '--text-warm-muted',
  '--up',
  '--up-candle',
  '--down',
  '--legend-bg',
  '--chip-bg',
  '--chart-btn-bg',
  '--hover',
  '--border',
  '--border-2',
  '--border-3',
  '--tooltip-bg',
]);

export function hasChartColors(colors) {
  return sanitizeChartColors(colors) !== null;
}

/**
 * Resolve complete canvas + CSS tokens for a specific chart slot.
 * If `colors` is empty, returns the current global theme definition unchanged.
 */
export function resolveChartTokens(colors, fallbackThemeId = activeThemeId()) {
  const clean = sanitizeChartColors(colors);
  const baseDef = getThemeDefinition((clean && clean.theme) || fallbackThemeId);
  if (!clean) {
    return {
      themeId: baseDef.id,
      mode: baseDef.mode,
      canvas: baseDef.canvas,
      css: baseDef.css,
      hasOverrides: false,
    };
  }
  const overrides = {};
  for (const k of CHART_COLOR_KEYS) {
    if (clean[k] !== undefined) overrides[k] = clean[k];
  }
  if (!Object.keys(overrides).length) {
    return {
      themeId: baseDef.id,
      mode: baseDef.mode,
      canvas: baseDef.canvas,
      css: baseDef.css,
      hasOverrides: clean.theme !== undefined && clean.theme !== fallbackThemeId,
    };
  }
  const built = buildThemeTokens(
    { id: `${baseDef.id}#chart`, ...overrides },
    baseDef.canvas,
    baseDef.css,
  );
  return {
    themeId: baseDef.id,
    mode: built.mode,
    canvas: built.canvas,
    css: built.css,
    hasOverrides: true,
  };
}

/**
 * Run synchronous rendering or indicator computation with per-chart colour overrides applied to `T`.
 * Fast-paths with zero copying when `colors` has no overrides. Always restores `T` in `finally`.
 */
export function withChartTheme(colors, fn) {
  const clean = sanitizeChartColors(colors);
  if (!clean) return fn();
  const resolved = resolveChartTokens(clean);
  const saved = { ...T };
  Object.assign(T, resolved.canvas);
  bumpThemeRevision();
  try {
    return fn(resolved.canvas);
  } finally {
    Object.assign(T, saved);
    bumpThemeRevision();
  }
}

/**
 * Scope per-chart CSS custom properties directly onto a chart cell DOM element so its legend,
 * OHLC values, and controls match its per-chart canvas colours. Passing null/empty clears overrides.
 */
export function applyChartCellColors(cellEl, colors) {
  if (!cellEl || !cellEl.style) return false;
  const setProp = typeof cellEl.style.setProperty === 'function';
  const rmProp = typeof cellEl.style.removeProperty === 'function';
  const clean = sanitizeChartColors(colors);
  if (!clean) {
    if (rmProp) {
      for (const v of CELL_CSS_VARS) cellEl.style.removeProperty(v);
    }
    if (cellEl.dataset) {
      delete cellEl.dataset.chartTheme;
      delete cellEl.dataset.chartColors;
    }
    return false;
  }
  const resolved = resolveChartTokens(clean);
  if (setProp) {
    for (const v of CELL_CSS_VARS) {
      if (resolved.css[v] !== undefined) cellEl.style.setProperty(v, resolved.css[v]);
    }
  }
  if (cellEl.dataset) {
    cellEl.dataset.chartTheme = resolved.themeId;
    cellEl.dataset.chartColors = 'custom';
  }
  return true;
}
