// Watchlist persistent state: multi-list, sections, flags, notes, columns, controls and legacy migration.
export const isStockId = id => /^(EQ|FUT):[^\s:]+$/.test(id || '');
// NIFTY is the separate index-futures chart, never a stock FUT:* alias.
export const cashStockId = id => (isStockId(id) ? id.replace(/^FUT:/, 'EQ:') : id);
export const cashStockPins = pins => [...new Set((Array.isArray(pins) ? pins : []).filter(isStockId).map(cashStockId))];

export const WATCHLIST_STATE_VERSION = 2;
export const BUILTIN_LIST_ALL = 'all';
export const BUILTIN_LIST_FNO = 'fno-cash';
export const BUILTIN_LISTS = [
  { id: BUILTIN_LIST_ALL, name: 'All markets', builtin: true },
  { id: BUILTIN_LIST_FNO, name: 'F&O cash stocks', builtin: true },
];

export const FLAG_COLORS = ['red', 'orange', 'amber', 'green', 'blue', 'purple'];
export const FLAG_LABELS = {
  red: 'Red',
  orange: 'Orange',
  amber: 'Amber',
  green: 'Green',
  blue: 'Blue',
  purple: 'Purple',
};

export const FILTER_MODES = ['All', 'Pinned', 'Gainers', 'Losers', 'Most active', 'Flagged', 'Notes'];
export const GROUP_MODES = ['none', 'section', 'assetType', 'venue', 'sector'];
export const GROUP_LABELS = {
  none: 'None',
  section: 'Section',
  assetType: 'Asset type',
  venue: 'Venue',
  sector: 'Sector',
};

export const MAX_NOTE_LENGTH = 2000;
export const MAX_NAME_LENGTH = 60;

export const COLUMN_DEFS = [
  { id: 'pin',       label: '★',      title: 'Pinned',         align: 'center', defaultVisible: true,  required: false, width: 22,  minWidth: 20, maxWidth: 44,  defaultDir: -1, sortable: true },
  { id: 'flag',      label: '⚑',      title: 'Flag',           align: 'center', defaultVisible: true,  required: false, width: 20,  minWidth: 18, maxWidth: 44,  defaultDir: -1, sortable: true },
  { id: 'symbol',    label: 'Symbol', title: 'Symbol',         align: 'left',   defaultVisible: true,  required: true,  width: 112, minWidth: 92, maxWidth: 280, defaultDir: 1,  sortable: true, flex: true },
  { id: 'ltp',       label: 'Last',   title: 'Last price',     align: 'right',  defaultVisible: true,  required: false, width: 68,  minWidth: 54, maxWidth: 160, defaultDir: -1, sortable: true },
  { id: 'chg',       label: 'Chg',    title: 'Change',         align: 'right',  defaultVisible: false, required: false, width: 62,  minWidth: 50, maxWidth: 140, defaultDir: -1, sortable: true },
  { id: 'chgPct',    label: 'Chg %',  title: 'Change %',       align: 'right',  defaultVisible: true,  required: false, width: 62,  minWidth: 52, maxWidth: 140, defaultDir: -1, sortable: true },
  { id: 'dayVolume', label: 'Vol',    title: 'Volume',         align: 'right',  defaultVisible: true,  required: false, width: 60,  minWidth: 50, maxWidth: 150, defaultDir: -1, sortable: true },
  { id: 'dayDelta',  label: 'Delta',  title: 'Captured delta', align: 'right',  defaultVisible: false, required: false, width: 64,  minWidth: 52, maxWidth: 150, defaultDir: -1, sortable: true },
  { id: 'prevClose', label: 'Prev',   title: 'Previous close', align: 'right',  defaultVisible: false, required: false, width: 68,  minWidth: 54, maxWidth: 150, defaultDir: -1, sortable: true },
  { id: 'oi',        label: 'OI',     title: 'Open interest',  align: 'right',  defaultVisible: false, required: false, width: 62,  minWidth: 50, maxWidth: 150, defaultDir: -1, sortable: true },
  { id: 'exchange',  label: 'Venue',  title: 'Venue',          align: 'left',   defaultVisible: false, required: false, width: 58,  minWidth: 46, maxWidth: 130, defaultDir: 1,  sortable: true },
  { id: 'assetType', label: 'Type',   title: 'Asset type',     align: 'left',   defaultVisible: false, required: false, width: 78,  minWidth: 56, maxWidth: 140, defaultDir: 1,  sortable: true },
  { id: 'sector',    label: 'Sector', title: 'Sector',         align: 'left',   defaultVisible: false, required: false, width: 92,  minWidth: 64, maxWidth: 200, defaultDir: 1,  sortable: true },
  { id: 'note',      label: 'Note',   title: 'Note',           align: 'left',   defaultVisible: false, required: false, width: 116, minWidth: 70, maxWidth: 280, defaultDir: 1,  sortable: true },
];

export const COLUMN_BY_ID = Object.fromEntries(COLUMN_DEFS.map(c => [c.id, c]));

export function canonicalSymbolId(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return cashStockId(trimmed);
}

export function cleanName(raw, fallback = 'Untitled') {
  const s = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ').slice(0, MAX_NAME_LENGTH) : '';
  return s || fallback;
}

export function cleanNote(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\r\n?/g, '\n').slice(0, MAX_NOTE_LENGTH).trim();
}

export function clampColumnWidth(colId, width) {
  const def = COLUMN_BY_ID[colId];
  if (!def) return 72;
  const n = Number(width);
  if (!Number.isFinite(n)) return def.width;
  return Math.max(def.minWidth, Math.min(def.maxWidth, Math.round(n)));
}

export function defaultColumns() {
  return COLUMN_DEFS.map(c => ({ id: c.id, visible: c.defaultVisible, width: c.width }));
}

export function normalizeColumns(saved) {
  const list = Array.isArray(saved) ? saved : [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const def = COLUMN_BY_ID[item.id];
    if (!def || seen.has(def.id)) continue;
    seen.add(def.id);
    out.push({
      id: def.id,
      visible: def.required ? true : Boolean(item.visible),
      width: clampColumnWidth(def.id, item.width),
    });
  }
  for (const def of COLUMN_DEFS) {
    if (!seen.has(def.id)) {
      out.push({ id: def.id, visible: def.defaultVisible, width: def.width });
    }
  }
  return out;
}

export function visibleColumns(columns) {
  const cols = normalizeColumns(columns);
  return cols
    .filter(c => c.visible)
    .map(c => ({ ...COLUMN_BY_ID[c.id], width: c.width, visible: true }));
}

export function gridTemplateForColumns(columns) {
  const vis = visibleColumns(columns);
  const template = vis.map(c => (c.flex ? `minmax(${c.width}px, 1fr)` : `${c.width}px`)).join(' ');
  const gap = 5;
  const padding = 16;
  const minWidth = vis.reduce((sum, c) => sum + c.width, 0) + Math.max(0, vis.length - 1) * gap + padding;
  return { template, minWidth, columns: vis };
}

function normalizeSectionBucket(raw) {
  const sections = [];
  const validIds = new Set();
  for (const sec of Array.isArray(raw?.sections) ? raw.sections : []) {
    if (!sec || typeof sec !== 'object') continue;
    const id = typeof sec.id === 'string' && sec.id.trim() ? sec.id.trim() : null;
    if (!id || validIds.has(id)) continue;
    validIds.add(id);
    sections.push({ id, name: cleanName(sec.name, 'Section') });
  }
  const sectionOf = {};
  if (raw?.sectionOf && typeof raw.sectionOf === 'object') {
    for (const [k, v] of Object.entries(raw.sectionOf)) {
      const symId = canonicalSymbolId(k);
      if (symId && typeof v === 'string' && validIds.has(v)) sectionOf[symId] = v;
    }
  }
  return { sections, sectionOf };
}

function normalizeCustomList(raw, usedIds) {
  if (!raw || typeof raw !== 'object') return null;
  let id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : '';
  if (!id || id === BUILTIN_LIST_ALL || id === BUILTIN_LIST_FNO || usedIds.has(id)) {
    id = nextId('list', usedIds);
  }
  usedIds.add(id);
  const symbols = [];
  const seenSyms = new Set();
  for (const s of Array.isArray(raw.symbols) ? raw.symbols : []) {
    const cid = canonicalSymbolId(s);
    if (!cid || seenSyms.has(cid)) continue;
    seenSyms.add(cid);
    symbols.push(cid);
  }
  const { sections, sectionOf } = normalizeSectionBucket(raw);
  const scopedSectionOf = {};
  for (const [symId, secId] of Object.entries(sectionOf)) {
    if (seenSyms.has(symId)) scopedSectionOf[symId] = secId;
  }
  return { id, name: cleanName(raw.name, 'Watchlist'), symbols, sections, sectionOf: scopedSectionOf };
}

export function nextId(prefix, existingSet) {
  let n = 1;
  while (existingSet.has(`${prefix}-${n}`)) n++;
  return `${prefix}-${n}`;
}

function normalizeControls(saved, legacyControls) {
  const src = saved && typeof saved === 'object' ? saved : {};
  const legacy = legacyControls && typeof legacyControls === 'object' ? legacyControls : {};
  const search = typeof src.search === 'string' ? src.search : (typeof legacy.search === 'string' ? legacy.search : '');
  const rawFilter = src.filter ?? legacy.filter ?? 'All';
  const filter = FILTER_MODES.includes(rawFilter) ? rawFilter : 'All';
  const flagFilter = FLAG_COLORS.includes(src.flagFilter) ? src.flagFilter : null;
  const assetFilter = ['All', 'EQ', 'FUT', 'INDEX', 'OTHER'].includes(src.assetFilter) ? src.assetFilter : 'All';
  const venueFilter = typeof src.venueFilter === 'string' && src.venueFilter.trim() ? src.venueFilter.trim() : 'All';
  const sectorFilter = typeof src.sectorFilter === 'string' && src.sectorFilter.trim() ? src.sectorFilter.trim() : 'All';
  const rawSort = src.sort ?? (legacy.sort === 'underlying' ? 'symbol' : legacy.sort) ?? 'symbol';
  const sort = rawSort === 'manual' || Boolean(COLUMN_BY_ID[rawSort]) ? rawSort : 'symbol';
  let direction = (src.direction ?? legacy.direction) === -1 ? -1 : 1;
  let finalSort = sort;
  if (filter === 'Most active') {
    finalSort = 'dayVolume';
    direction = -1;
  }
  const groupBy = GROUP_MODES.includes(src.groupBy) ? src.groupBy : 'none';
  return { search, filter, flagFilter, assetFilter, venueFilter, sectorFilter, sort: finalSort, direction, groupBy };
}

export function defaultWatchlistState() {
  return {
    version: WATCHLIST_STATE_VERSION,
    activeListId: BUILTIN_LIST_ALL,
    lists: [],
    builtinSections: {
      [BUILTIN_LIST_ALL]: { sections: [], sectionOf: {} },
      [BUILTIN_LIST_FNO]: { sections: [], sectionOf: {} },
    },
    pins: [],
    flags: {},
    notes: {},
    columns: defaultColumns(),
    controls: normalizeControls({}, {}),
    collapsedGroups: {},
    quickBarMode: 'pins',
    detailsOpen: true,
    selectedId: null,
  };
}

export function normalizeWatchlistState(saved, { legacyControls = null, legacyPins = [] } = {}) {
  const base = defaultWatchlistState();
  const hasSaved = Boolean(saved && typeof saved === 'object');
  const s = hasSaved ? saved : {};

  const usedIds = new Set([BUILTIN_LIST_ALL, BUILTIN_LIST_FNO]);
  const lists = [];
  for (const rawList of Array.isArray(s.lists) ? s.lists : []) {
    const normalized = normalizeCustomList(rawList, usedIds);
    if (normalized) lists.push(normalized);
  }

  const builtinSections = {
    [BUILTIN_LIST_ALL]: normalizeSectionBucket(s.builtinSections?.[BUILTIN_LIST_ALL]),
    [BUILTIN_LIST_FNO]: normalizeSectionBucket(s.builtinSections?.[BUILTIN_LIST_FNO]),
  };

  // Carry over pins from both saved state and legacy hub.pins (normalizing FUT:* -> EQ:*).
  const pinSet = new Set();
  for (const p of Array.isArray(s.pins) ? s.pins : []) {
    const cid = canonicalSymbolId(p);
    if (cid) pinSet.add(cid);
  }
  for (const p of Array.isArray(legacyPins) ? legacyPins : []) {
    const cid = canonicalSymbolId(p);
    if (cid) pinSet.add(cid);
  }
  const pins = [...pinSet];

  const flags = {};
  if (s.flags && typeof s.flags === 'object') {
    for (const [k, v] of Object.entries(s.flags)) {
      const cid = canonicalSymbolId(k);
      if (cid && FLAG_COLORS.includes(v)) flags[cid] = v;
    }
  }

  const notes = {};
  if (s.notes && typeof s.notes === 'object') {
    for (const [k, v] of Object.entries(s.notes)) {
      const cid = canonicalSymbolId(k);
      const text = cleanNote(v);
      if (cid && text) notes[cid] = text;
    }
  }

  const columns = normalizeColumns(s.columns);
  const controls = normalizeControls(hasSaved ? s.controls : null, hasSaved ? null : legacyControls);

  const validListIds = new Set([BUILTIN_LIST_ALL, BUILTIN_LIST_FNO, ...lists.map(l => l.id)]);
  let activeListId = typeof s.activeListId === 'string' && validListIds.has(s.activeListId)
    ? s.activeListId
    : base.activeListId;
  // Carry over explicit legacy F&O cash context only when the user had a saved cash search/filter and no v2 state yet.
  if (!hasSaved && legacyControls && legacyControls.kind === 'EQ' && (legacyControls.search || (legacyControls.filter && legacyControls.filter !== 'All'))) {
    activeListId = BUILTIN_LIST_FNO;
  }

  const collapsedGroups = {};
  if (s.collapsedGroups && typeof s.collapsedGroups === 'object') {
    for (const [k, v] of Object.entries(s.collapsedGroups)) {
      if (v) collapsedGroups[k] = true;
    }
  }

  return {
    version: WATCHLIST_STATE_VERSION,
    activeListId,
    lists,
    builtinSections,
    pins,
    flags,
    notes,
    columns,
    controls,
    collapsedGroups,
    quickBarMode: s.quickBarMode === 'flagged' ? 'flagged' : 'pins',
    detailsOpen: s.detailsOpen !== false,
    selectedId: typeof s.selectedId === 'string' && s.selectedId.trim() ? canonicalSymbolId(s.selectedId) : null,
  };
}

export function isBuiltinList(listId) {
  return listId === BUILTIN_LIST_ALL || listId === BUILTIN_LIST_FNO;
}

export function allListsMeta(state) {
  return [
    ...BUILTIN_LISTS,
    ...state.lists.map(l => ({ id: l.id, name: l.name, builtin: false, count: l.symbols.length })),
  ];
}

export function getListById(state, listId) {
  if (listId === BUILTIN_LIST_ALL) return BUILTIN_LISTS[0];
  if (listId === BUILTIN_LIST_FNO) return BUILTIN_LISTS[1];
  return state.lists.find(l => l.id === listId) || BUILTIN_LISTS[0];
}

export function getSectionBucket(state, listId) {
  if (isBuiltinList(listId)) {
    return state.builtinSections[listId] || { sections: [], sectionOf: {} };
  }
  const list = state.lists.find(l => l.id === listId);
  return list ? { sections: list.sections, sectionOf: list.sectionOf } : { sections: [], sectionOf: {} };
}

function updateSectionBucket(state, listId, updater) {
  if (isBuiltinList(listId)) {
    const cur = state.builtinSections[listId] || { sections: [], sectionOf: {} };
    const next = updater({ sections: [...cur.sections], sectionOf: { ...cur.sectionOf } });
    return { ...state, builtinSections: { ...state.builtinSections, [listId]: next } };
  }
  let changed = false;
  const lists = state.lists.map(l => {
    if (l.id !== listId) return l;
    changed = true;
    const next = updater({ sections: [...l.sections], sectionOf: { ...l.sectionOf } });
    return { ...l, sections: next.sections, sectionOf: next.sectionOf };
  });
  return changed ? { ...state, lists } : state;
}

// ------------------------------------------------------------------ list operations
export function createList(state, name, { symbols = [], sections = [], sectionOf = {} } = {}) {
  const used = new Set([BUILTIN_LIST_ALL, BUILTIN_LIST_FNO, ...state.lists.map(l => l.id)]);
  const id = nextId('list', used);
  const cleanSyms = [...new Set(symbols.map(canonicalSymbolId).filter(Boolean))];
  const symSet = new Set(cleanSyms);
  const bucket = normalizeSectionBucket({ sections, sectionOf });
  const scopedSectionOf = {};
  for (const [k, v] of Object.entries(bucket.sectionOf)) {
    if (symSet.has(k)) scopedSectionOf[k] = v;
  }
  const list = {
    id,
    name: cleanName(name, `Watchlist ${state.lists.length + 1}`),
    symbols: cleanSyms,
    sections: bucket.sections,
    sectionOf: scopedSectionOf,
  };
  return {
    ...state,
    activeListId: id,
    lists: [...state.lists, list],
  };
}

export function renameList(state, listId, name) {
  if (isBuiltinList(listId)) return state;
  const nextName = cleanName(name, '');
  if (!nextName) return state;
  return {
    ...state,
    lists: state.lists.map(l => (l.id === listId ? { ...l, name: nextName } : l)),
  };
}

export function duplicateList(state, listId, { resolvedSymbols = [] } = {}) {
  const src = getListById(state, listId);
  const bucket = getSectionBucket(state, listId);
  const symbols = src.builtin ? resolvedSymbols : src.symbols;
  return createList(state, `${src.name} copy`, {
    symbols,
    sections: bucket.sections.map(s => ({ ...s })),
    sectionOf: { ...bucket.sectionOf },
  });
}

export function deleteList(state, listId) {
  if (isBuiltinList(listId)) return state;
  const lists = state.lists.filter(l => l.id !== listId);
  if (lists.length === state.lists.length) return state;
  const activeListId = state.activeListId === listId ? BUILTIN_LIST_ALL : state.activeListId;
  return { ...state, lists, activeListId };
}

export function addSymbolToList(state, listId, symbolId, sectionId = null) {
  if (isBuiltinList(listId)) return state;
  const cid = canonicalSymbolId(symbolId);
  if (!cid) return state;
  return {
    ...state,
    lists: state.lists.map(l => {
      if (l.id !== listId) return l;
      const symbols = l.symbols.includes(cid) ? l.symbols : [...l.symbols, cid];
      const sectionOf = { ...l.sectionOf };
      if (sectionId && l.sections.some(s => s.id === sectionId)) sectionOf[cid] = sectionId;
      return { ...l, symbols, sectionOf };
    }),
  };
}

export function removeSymbolFromList(state, listId, symbolId) {
  if (isBuiltinList(listId)) return state;
  const cid = canonicalSymbolId(symbolId);
  return {
    ...state,
    lists: state.lists.map(l => {
      if (l.id !== listId) return l;
      const symbols = l.symbols.filter(id => id !== cid);
      const sectionOf = { ...l.sectionOf };
      delete sectionOf[cid];
      return { ...l, symbols, sectionOf };
    }),
  };
}

export function moveSymbolInList(state, listId, symbolId, targetIndex) {
  if (isBuiltinList(listId)) return state;
  const cid = canonicalSymbolId(symbolId);
  return {
    ...state,
    lists: state.lists.map(l => {
      if (l.id !== listId) return l;
      const from = l.symbols.indexOf(cid);
      if (from < 0) return l;
      const next = [...l.symbols];
      next.splice(from, 1);
      const to = Math.max(0, Math.min(next.length, targetIndex));
      next.splice(to, 0, cid);
      return { ...l, symbols: next };
    }),
  };
}

// ------------------------------------------------------------------ section operations
export function createSection(state, listId, name) {
  const secName = cleanName(name, '');
  if (!secName) return state;
  return updateSectionBucket(state, listId, bucket => {
    const used = new Set(bucket.sections.map(s => s.id));
    const id = nextId('sec', used);
    bucket.sections.push({ id, name: secName });
    return bucket;
  });
}

export function renameSection(state, listId, sectionId, name) {
  const secName = cleanName(name, '');
  if (!secName) return state;
  return updateSectionBucket(state, listId, bucket => {
    bucket.sections = bucket.sections.map(s => (s.id === sectionId ? { ...s, name: secName } : s));
    return bucket;
  });
}

export function deleteSection(state, listId, sectionId) {
  return updateSectionBucket(state, listId, bucket => {
    bucket.sections = bucket.sections.filter(s => s.id !== sectionId);
    for (const [k, v] of Object.entries(bucket.sectionOf)) {
      if (v === sectionId) delete bucket.sectionOf[k];
    }
    return bucket;
  });
}

export function moveSection(state, listId, sectionId, delta) {
  return updateSectionBucket(state, listId, bucket => {
    const idx = bucket.sections.findIndex(s => s.id === sectionId);
    if (idx < 0) return bucket;
    const to = Math.max(0, Math.min(bucket.sections.length - 1, idx + delta));
    if (to === idx) return bucket;
    const [item] = bucket.sections.splice(idx, 1);
    bucket.sections.splice(to, 0, item);
    return bucket;
  });
}

export function assignSymbolSection(state, listId, symbolId, sectionId) {
  const cid = canonicalSymbolId(symbolId);
  if (!cid) return state;
  return updateSectionBucket(state, listId, bucket => {
    if (!sectionId) {
      delete bucket.sectionOf[cid];
    } else if (bucket.sections.some(s => s.id === sectionId)) {
      bucket.sectionOf[cid] = sectionId;
    }
    return bucket;
  });
}

// ------------------------------------------------------------------ pins, flags, notes
export function togglePin(state, symbolId) {
  const cid = canonicalSymbolId(symbolId);
  if (!cid) return state;
  const set = new Set(state.pins);
  if (set.has(cid)) set.delete(cid);
  else set.add(cid);
  return { ...state, pins: [...set] };
}

export function mergeServerPins(state, serverPins, prevServerPins = []) {
  const currentCash = cashStockPins(serverPins);
  const prevCash = new Set(cashStockPins(prevServerPins));
  const nextCashSet = new Set(currentCash);
  const next = [];
  const seen = new Set();
  for (const id of state.pins) {
    // Keep non-stock pins untouched; for cash stocks, drop only those removed on server since last sync.
    if (isStockId(id) && prevCash.has(id) && !nextCashSet.has(id)) continue;
    if (!seen.has(id)) { seen.add(id); next.push(id); }
  }
  for (const id of currentCash) {
    if (!seen.has(id)) { seen.add(id); next.push(id); }
  }
  return { ...state, pins: next };
}

export function setFlag(state, symbolId, color) {
  const cid = canonicalSymbolId(symbolId);
  if (!cid) return state;
  const flags = { ...state.flags };
  if (!color || !FLAG_COLORS.includes(color)) delete flags[cid];
  else flags[cid] = color;
  return { ...state, flags };
}

export function setNote(state, symbolId, text) {
  const cid = canonicalSymbolId(symbolId);
  if (!cid) return state;
  const notes = { ...state.notes };
  const cleaned = cleanNote(text);
  if (!cleaned) delete notes[cid];
  else notes[cid] = cleaned;
  return { ...state, notes };
}

// ------------------------------------------------------------------ columns
export function setColumnVisible(state, colId, visible) {
  const def = COLUMN_BY_ID[colId];
  if (!def) return state;
  if (def.required && !visible) return state;
  return {
    ...state,
    columns: state.columns.map(c => (c.id === colId ? { ...c, visible: Boolean(visible) } : c)),
  };
}

export function resizeColumn(state, colId, width) {
  if (!COLUMN_BY_ID[colId]) return state;
  const clamped = clampColumnWidth(colId, width);
  return {
    ...state,
    columns: state.columns.map(c => (c.id === colId ? { ...c, width: clamped } : c)),
  };
}

export function reorderColumns(state, fromId, toId) {
  if (!fromId || !toId || fromId === toId) return state;
  const cols = [...state.columns];
  const from = cols.findIndex(c => c.id === fromId);
  const to = cols.findIndex(c => c.id === toId);
  if (from < 0 || to < 0) return state;
  const [moved] = cols.splice(from, 1);
  cols.splice(to, 0, moved);
  return { ...state, columns: cols };
}

export function moveColumnBy(state, colId, delta) {
  const cols = [...state.columns];
  const from = cols.findIndex(c => c.id === colId);
  if (from < 0) return state;
  const to = Math.max(0, Math.min(cols.length - 1, from + delta));
  if (to === from) return state;
  const [moved] = cols.splice(from, 1);
  cols.splice(to, 0, moved);
  return { ...state, columns: cols };
}

export function resetColumns(state) {
  return { ...state, columns: defaultColumns() };
}

// ------------------------------------------------------------------ controls & collapse
export function setSortColumn(state, colId) {
  const def = COLUMN_BY_ID[colId];
  if (!def && colId !== 'manual') return state;
  const cur = state.controls;
  const filter = cur.filter === 'Most active' ? 'All' : cur.filter;
  if (colId === 'manual') {
    return { ...state, controls: { ...cur, filter, sort: 'manual', direction: 1 } };
  }
  const direction = cur.sort === colId ? -cur.direction : def.defaultDir;
  return { ...state, controls: { ...cur, filter, sort: colId, direction } };
}

export function setFilterMode(state, filter) {
  if (!FILTER_MODES.includes(filter)) return state;
  const next = { ...state.controls, filter };
  if (filter === 'Most active') {
    next.sort = 'dayVolume';
    next.direction = -1;
  }
  if (filter !== 'Flagged') next.flagFilter = null;
  return { ...state, controls: next };
}

export function collapseKey(listId, groupBy, groupKey) {
  return `${listId}|${groupBy}|${groupKey}`;
}

export function toggleGroupCollapsed(state, listId, groupBy, groupKey) {
  const k = collapseKey(listId, groupBy, groupKey);
  const collapsedGroups = { ...state.collapsedGroups };
  if (collapsedGroups[k]) delete collapsedGroups[k];
  else collapsedGroups[k] = true;
  return { ...state, collapsedGroups };
}

export function resetFilters(state) {
  return {
    ...state,
    controls: {
      ...state.controls,
      search: '',
      filter: 'All',
      flagFilter: null,
      assetFilter: 'All',
      venueFilter: 'All',
      sectorFilter: 'All',
    },
  };
}
