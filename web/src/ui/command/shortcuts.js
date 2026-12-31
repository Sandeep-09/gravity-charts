// Editable keyboard shortcuts: chord normalization, conflict detection, persistence and field-safe dispatch.
import { Emitter, store } from '../../util.js';

export const SHORTCUT_STORAGE_KEY = 'shortcuts';

const MODIFIER_KEYS = new Set([
  'Control', 'Meta', 'Alt', 'Shift', 'AltGraph', 'CapsLock', 'NumLock', 'ScrollLock',
  'OS', 'Super', 'Hyper', 'Dead', 'Unidentified', 'Process',
]);

const CODE_TO_KEY = Object.freeze({
  Space: 'Space',
  Slash: '/',
  Backslash: '\\',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backquote: '`',
  Comma: ',',
  Period: '.',
  Semicolon: ';',
  Quote: "'",
  Enter: 'Enter',
  NumpadEnter: 'Enter',
  Escape: 'Escape',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Tab: 'Tab',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
});

const KEY_ALIASES = Object.freeze({
  esc: 'Escape',
  escape: 'Escape',
  del: 'Delete',
  delete: 'Delete',
  backspace: 'Backspace',
  bs: 'Backspace',
  enter: 'Enter',
  return: 'Enter',
  ret: 'Enter',
  space: 'Space',
  spacebar: 'Space',
  ' ': 'Space',
  tab: 'Tab',
  up: 'ArrowUp',
  arrowup: 'ArrowUp',
  '↑': 'ArrowUp',
  down: 'ArrowDown',
  arrowdown: 'ArrowDown',
  '↓': 'ArrowDown',
  left: 'ArrowLeft',
  arrowleft: 'ArrowLeft',
  '←': 'ArrowLeft',
  right: 'ArrowRight',
  arrowright: 'ArrowRight',
  '→': 'ArrowRight',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  plus: '+',
  minus: '-',
  slash: '/',
});

const SHIFTED_SYMBOLS = Object.freeze({
  '?': '/',
  '!': '1',
  '@': '2',
  '#': '3',
  '$': '4',
  '%': '5',
  '^': '6',
  '&': '7',
  '*': '8',
  '(': '9',
  ')': '0',
  '_': '-',
  '+': '=',
  '{': '[',
  '}': ']',
  '|': '\\',
  ':': ';',
  '"': "'",
  '<': ',',
  '>': '.',
  '~': '`',
});

const BROWSER_RESERVED = new Set([
  'Mod+W', 'Mod+Q', 'Mod+N', 'Mod+T', 'Mod+R', 'Mod+L', 'Mod+Tab', 'Mod+Shift+T', 'Mod+Shift+N',
]);

export const DEFAULT_SHORTCUTS = Object.freeze([
  { id: 'command.open', label: 'Command search', category: 'Navigation', defaultChord: 'Mod+K' },
  { id: 'symbol.search', label: 'Symbol search', category: 'Navigation', defaultChord: '/' },
  { id: 'indicators.open', label: 'Indicator browser', category: 'Indicators', defaultChord: 'Mod+I' },
  { id: 'shortcuts.open', label: 'Keyboard shortcuts', category: 'Navigation', defaultChord: 'Mod+/' },
  { id: 'drawing.undo', label: 'Undo drawing', category: 'Drawings', defaultChord: 'Mod+Z' },
  { id: 'drawing.redo', label: 'Redo drawing', category: 'Drawings', defaultChord: 'Mod+Shift+Z' },
  { id: 'drawing.delete', label: 'Delete selected drawing', category: 'Drawings', defaultChord: 'Delete' },
  { id: 'tool.cursor', label: 'Cursor / cancel', category: 'Tools', defaultChord: 'Escape' },
  { id: 'tool.trend', label: 'Trend Line', category: 'Tools', defaultChord: 'Alt+T' },
  { id: 'tool.hline', label: 'Horizontal Line', category: 'Tools', defaultChord: 'Alt+H' },
  { id: 'tool.ray', label: 'Ray', category: 'Tools', defaultChord: 'Alt+R' },
  { id: 'tool.rect', label: 'Rectangle', category: 'Tools', defaultChord: 'Alt+Shift+R' },
  { id: 'tool.text', label: 'Text', category: 'Tools', defaultChord: 'Alt+X' },
  { id: 'study.heatmap', label: 'Toggle Order Book Heatmap', category: 'Order Flow', defaultChord: 'Alt+Shift+H' },
  { id: 'study.footprint', label: 'Toggle Volume Footprint', category: 'Order Flow', defaultChord: 'Alt+Shift+F' },
  { id: 'panel.alerts', label: 'Price alerts', category: 'Panels', defaultChord: 'Alt+A' },
  { id: 'chart.zoomIn', label: 'Zoom in', category: 'Chart', defaultChord: 'ArrowUp' },
  { id: 'chart.zoomOut', label: 'Zoom out', category: 'Chart', defaultChord: 'ArrowDown' },
  { id: 'chart.panLeft', label: 'Pan left', category: 'Chart', defaultChord: 'ArrowLeft' },
  { id: 'chart.panRight', label: 'Pan right', category: 'Chart', defaultChord: 'ArrowRight' },
]);

export function isMacPlatform(nav = globalThis.navigator) {
  const raw = nav?.userAgentData?.platform || nav?.platform || nav?.userAgent || '';
  return /mac|iphone|ipad|ipod/i.test(String(raw));
}

/**
 * True when an event target is a typing field or inside one, so global shortcuts never clash with
 * inputs, textareas, selects, contenteditable elements or ARIA textboxes.
 */
export function isEditableTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable === true) return true;
  const ce = typeof target.getAttribute === 'function' ? target.getAttribute('contenteditable') : target.contentEditable;
  if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
  const role = String((typeof target.getAttribute === 'function' ? target.getAttribute('role') : target.role) || '').toLowerCase();
  if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
  if (typeof target.closest === 'function') {
    const match = target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"], [role="searchbox"]');
    if (match) return true;
  }
  return false;
}

/** Normalize a key + optional KeyboardEvent.code into a canonical key token, or null for modifiers. */
export function normalizeKey(key, code = '') {
  const c = String(code || '');
  if (/^Key([A-Z])$/.test(c)) return c.slice(3);
  if (/^Digit([0-9])$/.test(c)) return c.slice(5);
  if (/^Numpad([0-9])$/.test(c)) return c.slice(6);
  if (/^F([1-9]|1[0-2])$/.test(c)) return c;
  if (Object.hasOwn(CODE_TO_KEY, c)) return CODE_TO_KEY[c];

  if (key == null) return null;
  const k = String(key);
  if (!k || MODIFIER_KEYS.has(k)) return null;
  const lower = k.toLowerCase();
  if (Object.hasOwn(KEY_ALIASES, lower)) return KEY_ALIASES[lower];
  if (/^f([1-9]|1[0-2])$/i.test(k)) return k.toUpperCase();
  if (k.length === 1) {
    if (/[a-z]/i.test(k)) return k.toUpperCase();
    return k;
  }
  return null;
}

/**
 * Normalize a shortcut string ("Cmd+Shift+K", "ctrl+k", "⌥⇧H", "/") or KeyboardEvent-like object
 * into canonical form: [Mod+][Alt+][Shift+]<Key>. Returns null if invalid or modifier-only.
 */
export function normalizeChord(input) {
  if (!input) return null;
  let mod = false, alt = false, shift = false, baseKey = null;

  if (typeof input === 'object') {
    mod = !!(input.metaKey || input.ctrlKey);
    alt = !!input.altKey;
    shift = !!input.shiftKey;
    baseKey = normalizeKey(input.key, input.code);
    if (!baseKey) return null;
    if (Object.hasOwn(SHIFTED_SYMBOLS, baseKey) && !input.code) {
      shift = true;
      baseKey = SHIFTED_SYMBOLS[baseKey];
    }
  } else {
    const str = String(input);
    if (str === ' ') return 'Space';
    let raw = str.trim();
    if (!raw) return null;
    // Support compact Mac glyph chords like "⌘K" or "⌥⇧H".
    raw = raw
      .replace(/⌘/g, 'Mod+')
      .replace(/⌃/g, 'Mod+')
      .replace(/⌥/g, 'Alt+')
      .replace(/⇧/g, 'Shift+');
    // Preserve trailing literal '+' when written as "Mod++" or "+"
    const tokens = [];
    let cur = '';
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === '+' && cur.trim()) {
        tokens.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) tokens.push(cur.trim());
    if (!tokens.length) return null;

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      const low = tok.toLowerCase();
      const isLast = i === tokens.length - 1;
      if (!isLast && (low === 'mod' || low === 'cmd' || low === 'command' || low === 'meta' || low === 'ctrl' || low === 'control' || low === 'cmdorctrl')) {
        mod = true;
      } else if (!isLast && (low === 'alt' || low === 'option' || low === 'opt')) {
        alt = true;
      } else if (!isLast && (low === 'shift')) {
        shift = true;
      } else if (isLast) {
        if (low === 'mod' || low === 'cmd' || low === 'command' || low === 'meta' || low === 'ctrl' || low === 'control' || low === 'alt' || low === 'option' || low === 'opt' || low === 'shift') {
          return null;
        }
        if (Object.hasOwn(SHIFTED_SYMBOLS, tok)) {
          shift = true;
          baseKey = SHIFTED_SYMBOLS[tok];
        } else {
          baseKey = normalizeKey(tok);
        }
      } else {
        return null;
      }
    }
    if (!baseKey) return null;
  }

  const parts = [];
  if (mod) parts.push('Mod');
  if (alt) parts.push('Alt');
  if (shift) parts.push('Shift');
  parts.push(baseKey);
  return parts.join('+');
}

/** Validate a proposed shortcut chord and return any usability caution. */
export function validateChord(input) {
  const chord = normalizeChord(input);
  if (!chord) return { ok: false, chord: null, error: 'Press a key (optionally with Ctrl/Cmd, Alt or Shift).' };
  if (BROWSER_RESERVED.has(chord)) {
    return { ok: true, chord, warning: 'This combination may be reserved by your browser.' };
  }
  if (/^[A-Z0-9]$/.test(chord)) {
    return { ok: true, chord, warning: 'A single letter or digit can clash with quick symbol search.' };
  }
  return { ok: true, chord, warning: null };
}

const DISPLAY_MAC = Object.freeze({
  Mod: '⌘', Alt: '⌥', Shift: '⇧', Escape: 'Esc', Delete: 'Del', Backspace: '⌫',
  Enter: '↵', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Space: 'Space',
});
const DISPLAY_WIN = Object.freeze({
  Mod: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Escape: 'Esc', Delete: 'Del', Backspace: 'Bksp',
  Enter: 'Enter', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Space: 'Space',
});

/** Split a canonical chord into display keycap tokens. */
export function formatChordParts(chord, { mac = isMacPlatform() } = {}) {
  const norm = normalizeChord(chord);
  if (!norm) return [];
  const table = mac ? DISPLAY_MAC : DISPLAY_WIN;
  return norm.split('+').map(part => (Object.hasOwn(table, part) ? table[part] : part));
}

/** Format a canonical chord as a compact readable string. */
export function formatChord(chord, { mac = isMacPlatform() } = {}) {
  const parts = formatChordParts(chord, { mac });
  if (!parts.length) return '';
  return mac ? parts.join(' ') : parts.join('+');
}

function readOverrides(storage, key) {
  const raw = storage?.get?.(key, null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [id, value] of Object.entries(raw)) {
    if (typeof id !== 'string' || !id || id === '__proto__' || id === 'constructor' || id === 'prototype') continue;
    if (value === null || value === '') out[id] = null;
    else if (typeof value === 'string') {
      const norm = normalizeChord(value);
      if (norm) out[id] = norm;
    }
  }
  return out;
}

/**
 * Manages registered shortcut actions, persisted user overrides, conflict detection, resets,
 * and global keydown dispatch that stays out of editable fields.
 */
export class ShortcutManager extends Emitter {
  constructor({ storage = store, storageKey = SHORTCUT_STORAGE_KEY, actions = [], isBlocked = null } = {}) {
    super();
    this.storage = storage;
    this.storageKey = storageKey;
    this.isBlocked = isBlocked;
    this.paused = false;
    this._actions = new Map();
    this._overrides = readOverrides(storage, storageKey);
    if (actions.length) this.registerMany(actions);
  }

  register(action) {
    if (!action || typeof action.id !== 'string' || !action.id) throw new Error('Shortcut action requires a string id');
    const defaultChord = action.defaultChord ? normalizeChord(action.defaultChord) : null;
    const entry = {
      id: action.id,
      label: String(action.label || action.id),
      category: String(action.category || 'General'),
      defaultChord,
      editable: action.editable !== false,
      allowInInput: action.allowInInput === true,
      when: typeof action.when === 'function' ? action.when : null,
      run: typeof action.run === 'function' ? action.run : null,
    };
    this._actions.set(entry.id, entry);
    return entry;
  }

  registerMany(actions) {
    for (const a of actions || []) this.register(a);
    return this;
  }

  unregister(id) {
    return this._actions.delete(id);
  }

  get(id) {
    return this._actions.get(id) || null;
  }

  list() {
    return [...this._actions.values()].map(a => ({
      ...a,
      chord: this.getChord(a.id),
      isCustom: this.isCustom(a.id),
      conflicts: this.conflictsFor(a.id).map(c => ({ id: c.id, label: c.label, category: c.category })),
    }));
  }

  getDefaultChord(id) {
    return this._actions.get(id)?.defaultChord ?? null;
  }

  getChord(id) {
    if (Object.hasOwn(this._overrides, id)) return this._overrides[id];
    return this.getDefaultChord(id);
  }

  isCustom(id) {
    if (!Object.hasOwn(this._overrides, id)) return false;
    return this._overrides[id] !== this.getDefaultChord(id);
  }

  hasCustomBindings() {
    for (const id of this._actions.keys()) if (this.isCustom(id)) return true;
    return Object.keys(this._overrides).length > 0;
  }

  /** Return all actions (excluding `excludeId`) currently bound to `chord`. */
  findConflicts(chord, excludeId = null) {
    const norm = normalizeChord(chord);
    if (!norm) return [];
    const hits = [];
    for (const action of this._actions.values()) {
      if (action.id === excludeId) continue;
      if (this.getChord(action.id) === norm) hits.push(action);
    }
    return hits;
  }

  conflictsFor(id) {
    const chord = this.getChord(id);
    return chord ? this.findConflicts(chord, id) : [];
  }

  /** Map of canonical chord -> actions[] for every chord currently shared by 2+ actions. */
  allConflicts() {
    const byChord = new Map();
    for (const action of this._actions.values()) {
      const chord = this.getChord(action.id);
      if (!chord) continue;
      let list = byChord.get(chord);
      if (!list) byChord.set(chord, list = []);
      list.push(action);
    }
    const conflicts = new Map();
    for (const [chord, list] of byChord) if (list.length > 1) conflicts.set(chord, list);
    return conflicts;
  }

  _persist() {
    const clean = {};
    for (const [id, val] of Object.entries(this._overrides)) {
      const def = this.getDefaultChord(id);
      if (val !== def) clean[id] = val;
    }
    this._overrides = clean;
    return this.storage?.set?.(this.storageKey, clean) !== false;
  }

  /**
   * Assign a new chord to `id` (or null/'' to unbind).
   * When `reassign` is true, conflicting actions are unbound so no duplicate remains.
   */
  setChord(id, input, { reassign = false } = {}) {
    const action = this._actions.get(id);
    if (!action) return { ok: false, error: `Unknown shortcut "${id}".` };
    if (!action.editable) return { ok: false, error: `"${action.label}" cannot be reassigned.` };
    if (input === null || input === '') return this.clearChord(id);

    const check = validateChord(input);
    if (!check.ok) return { ok: false, chord: null, error: check.error, conflicts: [] };

    const conflicts = this.findConflicts(check.chord, id);
    const reassigned = [];
    if (reassign && conflicts.length) {
      for (const other of conflicts) {
        if (!other.editable) continue;
        this._overrides[other.id] = null;
        reassigned.push({ id: other.id, label: other.label, category: other.category });
      }
    }
    this._overrides[id] = check.chord;
    const saved = this._persist();
    const remainingConflicts = this.findConflicts(check.chord, id).map(c => ({ id: c.id, label: c.label, category: c.category }));
    this.emit('change', { type: 'set', id, chord: check.chord, conflicts: remainingConflicts });
    return {
      ok: true,
      chord: check.chord,
      warning: check.warning,
      conflicts: remainingConflicts,
      reassigned,
      saved,
    };
  }

  clearChord(id) {
    const action = this._actions.get(id);
    if (!action) return { ok: false, error: `Unknown shortcut "${id}".` };
    if (!action.editable) return { ok: false, error: `"${action.label}" cannot be cleared.` };
    this._overrides[id] = null;
    const saved = this._persist();
    this.emit('change', { type: 'clear', id, chord: null, conflicts: [] });
    return { ok: true, chord: null, conflicts: [], warning: null, saved };
  }

  reset(id) {
    const action = this._actions.get(id);
    if (!action) return { ok: false, error: `Unknown shortcut "${id}".` };
    delete this._overrides[id];
    const saved = this._persist();
    const chord = this.getChord(id);
    const conflicts = this.conflictsFor(id).map(c => ({ id: c.id, label: c.label, category: c.category }));
    this.emit('change', { type: 'reset', id, chord, conflicts });
    return { ok: true, chord, conflicts, saved };
  }

  resetAll() {
    this._overrides = {};
    const saved = this._persist();
    this.emit('change', { type: 'resetAll', id: null, chord: null, conflicts: [] });
    return { ok: true, saved };
  }

  setPaused(paused) {
    this.paused = !!paused;
  }

  shouldIgnoreEvent(event, action = null) {
    if (!event || this.paused || event.defaultPrevented || event.isComposing) return true;
    if (isEditableTarget(event.target) && !action?.allowInInput) return true;
    if (this.isBlocked && this.isBlocked(event, action)) return true;
    return false;
  }

  matchEvent(event) {
    if (!event || this.paused || event.defaultPrevented || event.isComposing) return [];
    const chord = normalizeChord(event);
    if (!chord) return [];
    const matches = [];
    for (const action of this._actions.values()) {
      if (this.getChord(action.id) !== chord) continue;
      if (this.shouldIgnoreEvent(event, action)) continue;
      if (action.when && !action.when(event)) continue;
      matches.push(action);
    }
    return matches;
  }

  handleKeydown(event) {
    const matches = this.matchEvent(event);
    if (!matches.length) return { handled: false, action: null, matches: [] };
    const action = matches[0];
    if (typeof event.preventDefault === 'function') event.preventDefault();
    if (matches.length > 1) this.emit('conflict', { chord: this.getChord(action.id), actions: matches });
    if (action.run) action.run(event);
    this.emit('run', { action, event, matches });
    return { handled: true, action, matches };
  }

  attach(target = globalThis.document) {
    if (!target || typeof target.addEventListener !== 'function') return () => {};
    const listener = e => this.handleKeydown(e);
    target.addEventListener('keydown', listener);
    return () => target.removeEventListener('keydown', listener);
  }
}
