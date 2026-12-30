// Persistent storage for saved custom themes and optional per-chart colour overrides,
// built on `store` in web/src/util.js without breaking existing `gravity.state` layouts.
import { Emitter, store } from '../../util.js';
import { isValidColor, normalizeHex, rgbToHex } from './color-math.js';
import { BUILTIN_BY_ID, EDITABLE_KEYS, PER_CHART_COLOR_KEYS, buildThemeTokens } from './palettes.js';

const STORAGE_KEY = 'themes';
export const THEME_NAME_MAX = 40;
export const CUSTOM_PREFIX = 'custom:';

const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
const EDITABLE_SET = new Set(EDITABLE_KEYS);
const CHART_KEY_SET = new Set(PER_CHART_COLOR_KEYS);

export const cleanThemeName = name =>
  String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, THEME_NAME_MAX).trim();

export const isCustomThemeId = id => typeof id === 'string' && id.startsWith(CUSTOM_PREFIX) && id.length > CUSTOM_PREFIX.length;

function slugify(name) {
  const s = cleanThemeName(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s.slice(0, 28) || 'theme';
}

/** Validate and normalize a map of theme overrides to safe colour strings. */
export function sanitizeOverrides(raw) {
  if (!isObject(raw)) return {};
  const out = {};
  for (const key of Object.keys(raw)) {
    if (!EDITABLE_SET.has(key)) continue;
    const val = raw[key];
    if (typeof val !== 'string') continue;
    const hex = normalizeHex(val);
    if (hex) out[key] = hex;
    else if (key === 'grid' && isValidColor(val)) out[key] = val.trim();
  }
  return out;
}

/** Validate and normalize per-chart colour overrides ({ theme?, bg?, up?, down?, ... }). Returns null when empty. */
export function sanitizeChartColors(raw) {
  if (!isObject(raw)) return null;
  const out = {};
  if (typeof raw.theme === 'string' && raw.theme.trim()) {
    const id = raw.theme.trim();
    if (/^[a-z0-9:_-]{1,64}$/i.test(id)) out.theme = id;
  }
  for (const key of Object.keys(raw)) {
    if (!CHART_KEY_SET.has(key)) continue;
    const val = raw[key];
    if (typeof val !== 'string') continue;
    const hex = normalizeHex(val);
    if (hex) out[key] = hex;
    else if (key === 'grid' && isValidColor(val)) out[key] = val.trim();
  }
  return Object.keys(out).length ? out : null;
}

/** Read sanitized per-chart colours from a chart settings object (`chart.s`). */
export function readChartColors(chartSettings) {
  return sanitizeChartColors(chartSettings?.colors);
}

/** Write (or delete when empty) per-chart colours onto a chart settings object (`chart.s`). */
export function writeChartColors(chartSettings, colors) {
  if (!isObject(chartSettings)) return null;
  const clean = sanitizeChartColors(colors);
  if (clean) chartSettings.colors = clean;
  else delete chartSettings.colors;
  return clean;
}

function normalizeSavedEntry(entry) {
  if (!isObject(entry) || !isCustomThemeId(entry.id)) return null;
  const name = cleanThemeName(entry.name);
  if (!name) return null;
  const base = typeof entry.base === 'string' && BUILTIN_BY_ID[entry.base] ? entry.base : 'dark';
  const mode = entry.mode === 'light' || entry.mode === 'dark' ? entry.mode : BUILTIN_BY_ID[base].mode;
  const overrides = sanitizeOverrides(entry.overrides);
  const rev = Number.isInteger(entry.rev) && entry.rev > 0 ? entry.rev : 1;
  const updatedAt = Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0;
  return { id: entry.id, name, base, mode, overrides, rev, updatedAt };
}

export class ThemeStore extends Emitter {
  constructor(storage = store) {
    super();
    this.storage = storage;
  }

  read() {
    const raw = this.storage.get(STORAGE_KEY, null);
    const saved = Array.isArray(raw?.saved)
      ? raw.saved.map(normalizeSavedEntry).filter(Boolean)
      : [];
    const chartColors = {};
    if (isObject(raw?.chartColors)) {
      for (const [slot, val] of Object.entries(raw.chartColors)) {
        if (!slot || slot === '__proto__' || slot === 'constructor' || slot === 'prototype') continue;
        const clean = sanitizeChartColors(val);
        if (clean) chartColors[slot] = clean;
      }
    }
    return { v: 1, saved, chartColors };
  }

  write(data) {
    const ok = this.storage.set(STORAGE_KEY, data) !== false;
    if (ok) this.emit('change', data);
    return ok;
  }

  list() {
    return this.read().saved;
  }

  get(id) {
    if (!isCustomThemeId(id)) return null;
    return this.read().saved.find(t => t.id === id) || null;
  }

  /**
   * Save a new custom theme or update an existing one (by id or case-insensitive name).
   * Returns { ok, status: 'saved' | 'replaced' | 'unnamed' | 'failed', theme }.
   */
  save({ id = null, name, base = 'dark', mode = null, overrides = {} }) {
    const clean = cleanThemeName(name);
    if (!clean) return { ok: false, status: 'unnamed', theme: null };
    const safeBase = BUILTIN_BY_ID[base] ? base : 'dark';
    const safeMode = mode === 'light' || mode === 'dark' ? mode : BUILTIN_BY_ID[safeBase].mode;
    const safeOverrides = sanitizeOverrides(overrides);
    const data = this.read();

    let idx = id ? data.saved.findIndex(t => t.id === id) : -1;
    if (idx < 0) idx = data.saved.findIndex(t => t.name.toLowerCase() === clean.toLowerCase());

    let theme;
    let status;
    if (idx >= 0) {
      const prev = data.saved[idx];
      theme = {
        id: prev.id,
        name: clean,
        base: safeBase,
        mode: safeMode,
        overrides: safeOverrides,
        rev: (prev.rev || 1) + 1,
        updatedAt: Date.now(),
      };
      data.saved[idx] = theme;
      status = 'replaced';
    } else {
      const usedIds = new Set(data.saved.map(t => t.id));
      const baseSlug = CUSTOM_PREFIX + slugify(clean);
      let nextId = baseSlug;
      let n = 2;
      while (usedIds.has(nextId)) nextId = `${baseSlug}-${n++}`;
      theme = {
        id: nextId,
        name: clean,
        base: safeBase,
        mode: safeMode,
        overrides: safeOverrides,
        rev: 1,
        updatedAt: Date.now(),
      };
      data.saved.push(theme);
      status = 'saved';
    }

    data.saved.sort((a, b) => a.name.localeCompare(b.name));
    if (!this.write(data)) return { ok: false, status: 'failed', theme: null };
    return { ok: true, status, theme };
  }

  duplicate(sourceId, newName) {
    const builtIn = BUILTIN_BY_ID[sourceId];
    if (builtIn) {
      return this.save({
        name: newName || `${builtIn.label} Copy`,
        base: builtIn.id,
        mode: builtIn.mode,
        overrides: {},
      });
    }
    const existing = this.get(sourceId);
    if (!existing) return { ok: false, status: 'missing', theme: null };
    return this.save({
      name: newName || `${existing.name} Copy`,
      base: existing.base,
      mode: existing.mode,
      overrides: { ...existing.overrides },
    });
  }

  rename(id, newName) {
    const clean = cleanThemeName(newName);
    if (!clean) return { ok: false, status: 'unnamed', theme: null };
    const data = this.read();
    const entry = data.saved.find(t => t.id === id);
    if (!entry) return { ok: false, status: 'missing', theme: null };
    if (data.saved.some(t => t.id !== id && t.name.toLowerCase() === clean.toLowerCase())) {
      return { ok: false, status: 'duplicate', theme: null };
    }
    entry.name = clean;
    entry.updatedAt = Date.now();
    data.saved.sort((a, b) => a.name.localeCompare(b.name));
    if (!this.write(data)) return { ok: false, status: 'failed', theme: null };
    return { ok: true, status: 'renamed', theme: entry };
  }

  remove(id) {
    const data = this.read();
    const before = data.saved.length;
    data.saved = data.saved.filter(t => t.id !== id);
    if (data.saved.length === before) return false;
    // Clear any per-chart theme references pointing to the deleted custom theme
    for (const [slot, cfg] of Object.entries(data.chartColors)) {
      if (cfg.theme === id) {
        const rest = { ...cfg };
        delete rest.theme;
        const clean = sanitizeChartColors(rest);
        if (clean) data.chartColors[slot] = clean;
        else delete data.chartColors[slot];
      }
    }
    return this.write(data);
  }

  // ---- Standalone per-chart colour slot helpers (complementing chart.s.colors)
  getChartColors(slotKey) {
    const all = this.read().chartColors;
    return Object.hasOwn(all, slotKey) ? all[slotKey] : null;
  }

  setChartColors(slotKey, colors) {
    const key = String(slotKey || '').trim();
    if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') return false;
    const data = this.read();
    const clean = sanitizeChartColors(colors);
    if (clean) data.chartColors[key] = clean;
    else delete data.chartColors[key];
    return this.write(data);
  }

  clearChartColors(slotKey) {
    return this.setChartColors(slotKey, null);
  }

  // ---- JSON export / import
  exportTheme(themeOrId) {
    let payload;
    if (typeof themeOrId === 'string') {
      const saved = this.get(themeOrId);
      const builtIn = BUILTIN_BY_ID[themeOrId];
      if (saved) payload = { name: saved.name, base: saved.base, mode: saved.mode, overrides: saved.overrides };
      else if (builtIn) payload = { name: builtIn.label, base: builtIn.id, mode: builtIn.mode, overrides: {} };
      else return null;
    } else if (isObject(themeOrId)) {
      payload = {
        name: cleanThemeName(themeOrId.name || themeOrId.label || 'Custom Theme'),
        base: BUILTIN_BY_ID[themeOrId.base] ? themeOrId.base : 'dark',
        mode: themeOrId.mode === 'light' ? 'light' : 'dark',
        overrides: sanitizeOverrides(themeOrId.overrides),
      };
    } else return null;
    return JSON.stringify({ format: 'gravity-theme', v: 1, ...payload }, null, 2);
  }

  importTheme(rawJson) {
    let parsed;
    try {
      parsed = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
    } catch {
      return { ok: false, status: 'invalid-json', theme: null };
    }
    if (!isObject(parsed) || parsed.format !== 'gravity-theme') {
      return { ok: false, status: 'invalid-format', theme: null };
    }
    const name = cleanThemeName(parsed.name);
    if (!name) return { ok: false, status: 'unnamed', theme: null };
    return this.save({
      name,
      base: parsed.base,
      mode: parsed.mode,
      overrides: parsed.overrides,
    });
  }
}

/** Build full runtime tokens for a saved custom entry (or inline draft). */
export function resolveCustomTheme(entry) {
  const baseDef = BUILTIN_BY_ID[entry.base] || BUILTIN_BY_ID.dark;
  const spec = {
    id: entry.id || '__draft',
    mode: entry.mode || baseDef.mode,
    ...sanitizeOverrides(entry.overrides),
  };
  const built = buildThemeTokens(spec, baseDef.canvas, baseDef.css);
  // Stamp revision into canvas.name so IndicatorSet.syncTheme() recomputes after in-place edits
  const revSuffix = entry.rev > 1 ? `@${entry.rev}` : '';
  built.canvas.name = `${entry.id || '__draft'}${revSuffix}`;
  return {
    id: entry.id || '__draft',
    label: entry.name || 'Custom Theme',
    mode: built.mode,
    description: `Custom theme based on ${baseDef.label}`,
    colorBlindSafe: false,
    highContrast: false,
    isDefault: false,
    builtIn: false,
    base: baseDef.id,
    overrides: sanitizeOverrides(entry.overrides),
    rev: entry.rev || 1,
    canvas: built.canvas,
    css: built.css,
    bgHex: rgbToHex(built.canvas.bg, '#121214'),
  };
}

export const themeStore = new ThemeStore();
