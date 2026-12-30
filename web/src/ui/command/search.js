// Command search engine: provider aggregation, query prefixes, deterministic scoring and recents.
import { Emitter, store } from '../../util.js';

export const RECENTS_STORAGE_KEY = 'commandRecents';
export const MAX_RECENTS = 12;

export const CATEGORIES = Object.freeze([
  { id: 'all', label: 'All', prefix: '' },
  { id: 'symbol', label: 'Symbols', prefix: '$' },
  { id: 'indicator', label: 'Indicators', prefix: '~' },
  { id: 'tool', label: 'Tools', prefix: '/' },
  { id: 'layout', label: 'Layouts', prefix: '@' },
  { id: 'setting', label: 'Settings', prefix: '>' },
]);

const CATEGORY_ORDER = Object.freeze({
  symbol: 0,
  indicator: 1,
  tool: 2,
  layout: 3,
  setting: 4,
});

const PREFIX_MAP = Object.freeze({
  '$': 'symbol',
  '~': 'indicator',
  '/': 'tool',
  '@': 'layout',
  '>': 'setting',
  ':': 'setting',
});

const WORD_PREFIX_MAP = Object.freeze({
  sym: 'symbol',
  symbol: 'symbol',
  symbols: 'symbol',
  ind: 'indicator',
  indicator: 'indicator',
  indicators: 'indicator',
  fx: 'indicator',
  tool: 'tool',
  tools: 'tool',
  draw: 'tool',
  layout: 'layout',
  layouts: 'layout',
  set: 'setting',
  setting: 'setting',
  settings: 'setting',
});

export function normalizeText(value) {
  return String(value ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Parse a raw command search query with optional category prefix ($ ~ / @ > or word:).
 * Returns { category: string | null, text: string, raw: string }.
 */
export function parseQuery(raw) {
  const s = String(raw ?? '');
  const trimmed = s.trim();
  if (!trimmed) return { category: null, text: '', raw: s };

  const first = trimmed[0];
  if (Object.hasOwn(PREFIX_MAP, first)) {
    return { category: PREFIX_MAP[first], text: normalizeText(trimmed.slice(1)), raw: s };
  }
  const m = /^([a-z]+):(.*)$/i.exec(trimmed);
  if (m && Object.hasOwn(WORD_PREFIX_MAP, m[1].toLowerCase())) {
    return { category: WORD_PREFIX_MAP[m[1].toLowerCase()], text: normalizeText(m[2]), raw: s };
  }
  return { category: null, text: normalizeText(trimmed), raw: s };
}

const isBoundary = (str, idx) => idx === 0 || /[\s/_\-.:()]/.test(str[idx - 1]);

/**
 * Deterministic ordered-subsequence score for `term` inside `text`.
 * Returns 0 when not a subsequence, otherwise 15..39 (always below substring 45).
 */
export function subsequenceScore(term, text) {
  if (!term || !text || term.length > text.length) return 0;
  let pos = 0, prev = -2, consecutive = 0, boundaries = 0;
  for (let i = 0; i < term.length; i++) {
    const ch = term[i];
    // Prefer a word-boundary match at or after pos, else the earliest match after pos.
    let hit = -1;
    let scan = text.indexOf(ch, pos);
    while (scan !== -1) {
      if (hit === -1) hit = scan;
      if (isBoundary(text, scan)) { hit = scan; break; }
      scan = text.indexOf(ch, scan + 1);
    }
    if (hit === -1) return 0;
    if (hit === prev + 1) consecutive++;
    if (isBoundary(text, hit)) boundaries++;
    prev = hit;
    pos = hit + 1;
  }
  return Math.min(39, 15 + consecutive * 2 + boundaries * 3);
}

/** Score a single query token against a field string. */
function scoreField(term, text, { exact, prefix, wordPrefix, substring, allowSubseq = false }) {
  if (!text) return 0;
  if (text === term) return exact;
  if (text.startsWith(term)) return prefix;
  let idx = text.indexOf(term);
  while (idx !== -1) {
    if (isBoundary(text, idx)) return wordPrefix;
    idx = text.indexOf(term, idx + 1);
  }
  if (text.includes(term)) return substring;
  return allowSubseq ? subsequenceScore(term, text) : 0;
}

/**
 * Score a normalized command item against a parsed lowercase query string.
 * Returns 0 when any query token fails to match, otherwise a positive numeric rank.
 */
export function scoreCommand(queryText, item, { recentRank = -1 } = {}) {
  const q = normalizeText(queryText);
  const recencyBoost = recentRank >= 0 ? Math.max(0, 12 - recentRank * 2) : 0;
  if (!q) return recentRank >= 0 ? 100 - recentRank : 1;

  const title = normalizeText(item.title);
  const id = normalizeText(item.id);
  const subtitle = normalizeText(item.subtitle);
  const category = normalizeText(item.category);
  const keywords = Array.isArray(item.keywords) ? item.keywords.map(normalizeText).filter(Boolean) : [];

  const terms = q.split(' ');
  let total = 0;

  for (const term of terms) {
    let best = scoreField(term, title, { exact: 100, prefix: 80, wordPrefix: 65, substring: 45, allowSubseq: true });
    const idScore = scoreField(term, id, { exact: 96, prefix: 76, wordPrefix: 60, substring: 42, allowSubseq: false });
    if (idScore > best) best = idScore;
    for (const kw of keywords) {
      const kwScore = scoreField(term, kw, { exact: 40, prefix: 32, wordPrefix: 30, substring: 24, allowSubseq: false });
      if (kwScore > best) best = kwScore;
    }
    const subScore = scoreField(term, subtitle, { exact: 30, prefix: 28, wordPrefix: 28, substring: 20, allowSubseq: false });
    if (subScore > best) best = subScore;
    const catScore = scoreField(term, category, { exact: 18, prefix: 14, wordPrefix: 14, substring: 0, allowSubseq: false });
    if (catScore > best) best = catScore;

    if (best <= 0) return 0;
    total += best;
  }

  if (title === q || id === q) total += 50;
  else if (title.startsWith(q) || id.startsWith(q)) total += 20;

  return total + recencyBoost;
}

export function commandKey(item) {
  return `${item.category}:${item.id}`;
}

/** Persistent list of recently executed command items, stored via `store`. */
export class RecentCommands extends Emitter {
  constructor({ storage = store, storageKey = RECENTS_STORAGE_KEY, max = MAX_RECENTS } = {}) {
    super();
    this.storage = storage;
    this.storageKey = storageKey;
    this.max = Math.max(1, max);
  }

  list() {
    const raw = this.storage?.get?.(this.storageKey, []);
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(r => r && typeof r === 'object' && typeof r.id === 'string' && typeof r.category === 'string')
      .slice(0, this.max);
  }

  record(item, now = Date.now()) {
    if (!item || typeof item.id !== 'string' || typeof item.category !== 'string') return false;
    const key = commandKey(item);
    const next = [
      { key, id: item.id, category: item.category, title: String(item.title || item.id), usedAt: now },
      ...this.list().filter(r => `${r.category}:${r.id}` !== key),
    ].slice(0, this.max);
    const ok = this.storage?.set?.(this.storageKey, next) !== false;
    this.emit('change', next);
    return ok;
  }

  rankOf(item) {
    if (!item) return -1;
    const key = commandKey(item);
    return this.list().findIndex(r => `${r.category}:${r.id}` === key);
  }

  clear() {
    const ok = this.storage?.set?.(this.storageKey, []) !== false;
    this.emit('change', []);
    return ok;
  }
}

function normalizeItem(raw, fallbackCategory) {
  if (!raw || typeof raw !== 'object' || !raw.id) return null;
  const category = String(raw.category || fallbackCategory || 'setting');
  return {
    id: String(raw.id),
    category,
    title: String(raw.title || raw.label || raw.id),
    subtitle: raw.subtitle != null ? String(raw.subtitle) : '',
    keywords: Array.isArray(raw.keywords) ? raw.keywords.map(String) : [],
    shortcutId: raw.shortcutId ? String(raw.shortcutId) : null,
    shortcut: raw.shortcut ? String(raw.shortcut) : null,
    badge: raw.badge ? String(raw.badge) : '',
    icon: raw.icon ? String(raw.icon) : '',
    disabled: raw.disabled === true,
    disabledReason: raw.disabledReason ? String(raw.disabledReason) : '',
    run: typeof raw.run === 'function' ? raw.run : null,
    meta: raw.meta ?? null,
  };
}

/**
 * Aggregates provider functions for symbols, indicators, tools, settings and layouts,
 * performs ranked search and resolves recent items against current provider output.
 */
export class CommandSearch {
  constructor({ providers = {}, recents = new RecentCommands(), shortcuts = null } = {}) {
    this.providers = new Map();
    this.recents = recents;
    this.shortcuts = shortcuts;
    const aliases = {
      symbols: 'symbol', symbol: 'symbol',
      indicators: 'indicator', indicator: 'indicator',
      tools: 'tool', tool: 'tool',
      settings: 'setting', setting: 'setting',
      layouts: 'layout', layout: 'layout',
    };
    for (const [k, fn] of Object.entries(providers || {})) {
      const cat = aliases[k] || k;
      if (typeof fn === 'function') this.addProvider(cat, fn);
    }
  }

  addProvider(category, fn) {
    if (typeof fn !== 'function') throw new Error('Provider must be a function');
    let list = this.providers.get(category);
    if (!list) this.providers.set(category, list = []);
    list.push(fn);
    return this;
  }

  collect(queryText = '', { category = 'all', context = {} } = {}) {
    const out = [];
    const seen = new Set();
    const cats = category && category !== 'all' ? [category] : [...this.providers.keys()];
    for (const cat of cats) {
      const fns = this.providers.get(cat) || [];
      for (const fn of fns) {
        let rows;
        try {
          rows = fn(queryText, context);
        } catch {
          rows = [];
        }
        if (!Array.isArray(rows)) continue;
        for (const raw of rows) {
          const item = normalizeItem(raw, cat);
          if (!item) continue;
          const k = commandKey(item);
          if (seen.has(k)) continue;
          seen.add(k);
          if (this.shortcuts && item.shortcutId) {
            item.shortcut = this.shortcuts.getChord(item.shortcutId);
          }
          out.push(item);
        }
      }
    }
    return out;
  }

  search(rawQuery = '', { activeCategory = 'all', limit = 60, context = {} } = {}) {
    const parsed = parseQuery(rawQuery);
    const effectiveCategory = parsed.category || activeCategory || 'all';
    const items = this.collect(parsed.text, { category: effectiveCategory, context });
    const recentEntries = this.recents ? this.recents.list() : [];
    const recentMap = new Map(recentEntries.map((r, idx) => [`${r.category}:${r.id}`, idx]));

    if (!parsed.text) {
      const byKey = new Map(items.map(it => [commandKey(it), it]));
      const recents = [];
      for (const entry of recentEntries) {
        const live = byKey.get(`${entry.category}:${entry.id}`);
        if (live) recents.push(live);
      }
      const recentSet = new Set(recents.map(commandKey));
      const rest = items.filter(it => !recentSet.has(commandKey(it)));
      const ordered = [...recents, ...rest].slice(0, limit);
      return {
        parsed,
        effectiveCategory,
        recents: recents.slice(0, limit),
        items: ordered,
        total: items.length,
      };
    }

    const scored = [];
    for (const item of items) {
      const recentRank = recentMap.has(commandKey(item)) ? recentMap.get(commandKey(item)) : -1;
      const score = scoreCommand(parsed.text, item, { recentRank });
      if (score > 0) scored.push({ item, score });
    }
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const la = a.item.title.length, lb = b.item.title.length;
      if (la !== lb) return la - lb;
      const ta = a.item.title.localeCompare(b.item.title);
      if (ta !== 0) return ta;
      return (CATEGORY_ORDER[a.item.category] ?? 99) - (CATEGORY_ORDER[b.item.category] ?? 99);
    });

    return {
      parsed,
      effectiveCategory,
      recents: [],
      items: scored.slice(0, limit).map(s => ({ ...s.item, _score: s.score })),
      total: scored.length,
    };
  }

  execute(item, context = {}) {
    if (!item || item.disabled) return { ok: false, reason: item?.disabledReason || 'Unavailable' };
    if (this.recents) this.recents.record(item);
    if (typeof item.run === 'function') item.run(item, context);
    return { ok: true, item };
  }
}
