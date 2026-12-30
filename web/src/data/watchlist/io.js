// Watchlist import and export: JSON (full fidelity), CSV (RFC 4180), and plain symbol lists with section headers.
import {
  BUILTIN_LIST_ALL,
  BUILTIN_LIST_FNO,
  FLAG_COLORS,
  canonicalSymbolId,
  cleanName,
  cleanNote,
  getListById,
  getSectionBucket,
  nextId,
  normalizeColumns,
} from './state.js';

export const EXPORT_FORMAT = 'gravity-watchlist';
export const EXPORT_VERSION = 1;

const CSV_HEADERS = ['Symbol', 'Name', 'Section', 'AssetType', 'Venue', 'Sector', 'Pinned', 'Flag', 'Last', 'ChangePct', 'Volume', 'Note'];

export function csvEscape(value) {
  if (value == null) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) return '"' + str.replace(/"/g, '""') + '"';
  return str;
}

export function exportWatchlistCSV(rows, { state = null, listId = null } = {}) {
  const activeId = listId || state?.activeListId || BUILTIN_LIST_ALL;
  const bucket = state ? getSectionBucket(state, activeId) : { sections: [], sectionOf: {} };
  const secNameById = new Map(bucket.sections.map(s => [s.id, s.name]));
  const pinSet = new Set(state?.pins || []);
  const flags = state?.flags || {};
  const notes = state?.notes || {};

  const lines = [CSV_HEADERS.join(',')];
  for (const r of rows || []) {
    const secName = secNameById.get(bucket.sectionOf[r.id]) || '';
    lines.push([
      r.id,
      r.name || r.underlying || '',
      secName,
      r.assetType || '',
      r.exchange || '',
      r.sector || '',
      pinSet.has(r.id) ? 'yes' : '',
      flags[r.id] || '',
      r.ltp != null && Number.isFinite(r.ltp) ? r.ltp.toFixed(r.decimals ?? 2) : '',
      r.chgPct != null && Number.isFinite(r.chgPct) ? r.chgPct.toFixed(2) : '',
      r.dayVolume != null && Number.isFinite(r.dayVolume) ? String(Math.round(r.dayVolume)) : '',
      notes[r.id] || '',
    ].map(csvEscape).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

export function exportWatchlistJSON(state, { scope = 'active', activeRows = [], now = Date.now() } = {}) {
  const exportedAt = new Date(now).toISOString();
  if (scope === 'all') {
    return JSON.stringify({
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      exportedAt,
      scope: 'all',
      lists: state.lists.map(l => ({
        id: l.id,
        name: l.name,
        symbols: [...l.symbols],
        sections: l.sections.map(s => ({ id: s.id, name: s.name })),
        sectionOf: { ...l.sectionOf },
      })),
      builtinSections: {
        [BUILTIN_LIST_ALL]: {
          sections: (state.builtinSections?.[BUILTIN_LIST_ALL]?.sections || []).map(s => ({ id: s.id, name: s.name })),
          sectionOf: { ...(state.builtinSections?.[BUILTIN_LIST_ALL]?.sectionOf || {}) },
        },
        [BUILTIN_LIST_FNO]: {
          sections: (state.builtinSections?.[BUILTIN_LIST_FNO]?.sections || []).map(s => ({ id: s.id, name: s.name })),
          sectionOf: { ...(state.builtinSections?.[BUILTIN_LIST_FNO]?.sectionOf || {}) },
        },
      },
      pins: [...state.pins],
      flags: { ...state.flags },
      notes: { ...state.notes },
      columns: state.columns.map(c => ({ id: c.id, visible: c.visible, width: c.width })),
    }, null, 2);
  }

  const list = getListById(state, state.activeListId);
  const bucket = getSectionBucket(state, state.activeListId);
  const symbols = list.builtin ? activeRows.map(r => r.id) : [...list.symbols];
  const symSet = new Set(symbols);
  const scopedPins = state.pins.filter(id => symSet.has(id));
  const scopedFlags = {};
  const scopedNotes = {};
  const scopedSectionOf = {};
  for (const id of symbols) {
    if (state.flags[id]) scopedFlags[id] = state.flags[id];
    if (state.notes[id]) scopedNotes[id] = state.notes[id];
    if (bucket.sectionOf[id]) scopedSectionOf[id] = bucket.sectionOf[id];
  }
  return JSON.stringify({
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt,
    scope: 'active',
    lists: [{
      id: list.builtin ? 'exported-list' : list.id,
      name: list.name,
      symbols,
      sections: bucket.sections.map(s => ({ id: s.id, name: s.name })),
      sectionOf: scopedSectionOf,
    }],
    pins: scopedPins,
    flags: scopedFlags,
    notes: scopedNotes,
    columns: state.columns.map(c => ({ id: c.id, visible: c.visible, width: c.width })),
  }, null, 2);
}

// RFC 4180 CSV parser (handles quoted fields, escaped quotes, embedded newlines, BOM).
export function parseCSV(input) {
  const text = String(input || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter(r => r.some(cell => cell.trim() !== ''));
}

export function buildCatalogLookup(catalogRows = []) {
  const byId = new Map();
  const bySymbol = new Map();
  const byUnderlying = new Map();
  for (const r of catalogRows) {
    if (!r?.id) continue;
    byId.set(r.id.toUpperCase(), r.id);
    if (r.symbol) bySymbol.set(String(r.symbol).toUpperCase(), r.id);
    if (r.underlying) {
      const u = String(r.underlying).toUpperCase();
      if (!byUnderlying.has(u) || r.kind === 'EQ') byUnderlying.set(u, r.id);
    }
  }
  return { byId, bySymbol, byUnderlying };
}

export function resolveImportedSymbol(rawToken, lookup) {
  if (typeof rawToken !== 'string') return '';
  let token = rawToken.trim();
  if (!token) return '';
  // Accept exchange:ticker forms like NSE:SBIN or CME:NQ if matching catalog.
  const upper = token.toUpperCase();
  const canonical = canonicalSymbolId(upper);
  if (lookup.byId.has(canonical)) return lookup.byId.get(canonical);
  if (lookup.bySymbol.has(upper)) return lookup.bySymbol.get(upper);
  if (lookup.byUnderlying.has(upper)) return lookup.byUnderlying.get(upper);
  if (/^[A-Z]+:[^\s:]+$/.test(upper) && !/^(EQ|FUT):/.test(upper)) {
    const bare = upper.split(':')[1];
    if (lookup.byUnderlying.has(bare)) return lookup.byUnderlying.get(bare);
    if (lookup.bySymbol.has(bare)) return lookup.bySymbol.get(bare);
    if (lookup.byId.has(bare)) return lookup.byId.get(bare);
  }
  // Keep valid custom/offline symbols normalized (reject whitespace or invalid garbage).
  if (/^[^\s,;]{1,32}$/.test(canonical)) return canonical;
  return '';
}

function listNameFromFilename(filename) {
  if (!filename) return 'Imported watchlist';
  const base = String(filename).replace(/^.*[\\/]/, '').replace(/\.(json|csv|txt)$/i, '').trim();
  return cleanName(base, 'Imported watchlist');
}

function parseJSONImport(text, filename, lookup) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: 'Could not read JSON file — check for syntax errors.' };
  }
  if (!data || typeof data !== 'object') {
    return { ok: false, error: 'Watchlist JSON must be an object or symbol array.' };
  }

  // Support plain array of symbol strings as a convenience.
  if (Array.isArray(data)) {
    const symbols = [...new Set(data.map(s => resolveImportedSymbol(String(s), lookup)).filter(Boolean))];
    if (!symbols.length) return { ok: false, error: 'No valid symbols found in JSON array.' };
    return {
      ok: true,
      format: 'json',
      lists: [{ name: listNameFromFilename(filename), symbols, sections: [], sectionOf: {} }],
      builtinSections: null,
      pins: [],
      flags: {},
      notes: {},
      columns: null,
    };
  }

  const rawLists = Array.isArray(data.lists)
    ? data.lists
    : Array.isArray(data.symbols)
      ? [{ name: data.name || listNameFromFilename(filename), symbols: data.symbols, sections: data.sections, sectionOf: data.sectionOf }]
      : [];

  const lists = [];
  for (const raw of rawLists) {
    if (!raw || typeof raw !== 'object') continue;
    const symbols = [];
    const seen = new Set();
    for (const s of Array.isArray(raw.symbols) ? raw.symbols : []) {
      const id = resolveImportedSymbol(typeof s === 'string' ? s : s?.id || s?.symbol || '', lookup);
      if (id && !seen.has(id)) { seen.add(id); symbols.push(id); }
    }
    const sections = [];
    const secIdSet = new Set();
    for (const sec of Array.isArray(raw.sections) ? raw.sections : []) {
      if (!sec || typeof sec !== 'object') continue;
      const sid = typeof sec.id === 'string' && sec.id.trim() ? sec.id.trim() : nextId('sec', secIdSet);
      if (secIdSet.has(sid)) continue;
      secIdSet.add(sid);
      sections.push({ id: sid, name: cleanName(sec.name, 'Section') });
    }
    const sectionOf = {};
    if (raw.sectionOf && typeof raw.sectionOf === 'object') {
      for (const [k, v] of Object.entries(raw.sectionOf)) {
        const id = resolveImportedSymbol(k, lookup);
        if (id && seen.has(id) && typeof v === 'string' && secIdSet.has(v)) sectionOf[id] = v;
      }
    }
    lists.push({
      name: cleanName(raw.name, listNameFromFilename(filename)),
      symbols,
      sections,
      sectionOf,
    });
  }

  const pins = [...new Set((Array.isArray(data.pins) ? data.pins : []).map(p => resolveImportedSymbol(String(p), lookup)).filter(Boolean))];
  const flags = {};
  if (data.flags && typeof data.flags === 'object') {
    for (const [k, v] of Object.entries(data.flags)) {
      const id = resolveImportedSymbol(k, lookup);
      const col = typeof v === 'string' ? v.trim().toLowerCase() : '';
      if (id && FLAG_COLORS.includes(col)) flags[id] = col;
    }
  }
  const notes = {};
  if (data.notes && typeof data.notes === 'object') {
    for (const [k, v] of Object.entries(data.notes)) {
      const id = resolveImportedSymbol(k, lookup);
      const cleaned = cleanNote(v);
      if (id && cleaned) notes[id] = cleaned;
    }
  }
  const columns = Array.isArray(data.columns) ? normalizeColumns(data.columns) : null;

  let builtinSections = null;
  if (data.builtinSections && typeof data.builtinSections === 'object') {
    builtinSections = {};
    for (const bid of [BUILTIN_LIST_ALL, BUILTIN_LIST_FNO]) {
      const src = data.builtinSections[bid];
      if (!src || typeof src !== 'object') continue;
      const sections = [];
      const secIdSet = new Set();
      for (const sec of Array.isArray(src.sections) ? src.sections : []) {
        const sid = typeof sec?.id === 'string' && sec.id.trim() ? sec.id.trim() : nextId('sec', secIdSet);
        if (secIdSet.has(sid)) continue;
        secIdSet.add(sid);
        sections.push({ id: sid, name: cleanName(sec?.name, 'Section') });
      }
      const sectionOf = {};
      if (src.sectionOf && typeof src.sectionOf === 'object') {
        for (const [k, v] of Object.entries(src.sectionOf)) {
          const id = resolveImportedSymbol(k, lookup);
          if (id && typeof v === 'string' && secIdSet.has(v)) sectionOf[id] = v;
        }
      }
      builtinSections[bid] = { sections, sectionOf };
    }
  }

  if (!lists.length && !pins.length && !Object.keys(flags).length && !Object.keys(notes).length) {
    return { ok: false, error: 'JSON file does not contain any watchlist entries, pins, flags or notes.' };
  }

  return { ok: true, format: 'json', lists, builtinSections, pins, flags, notes, columns };
}

function parseCSVImport(text, filename, lookup) {
  const table = parseCSV(text);
  if (!table.length) return { ok: false, error: 'CSV file is empty.' };
  const first = table[0].map(h => h.trim().toLowerCase());
  const colIdx = {
    symbol: first.findIndex(h => ['symbol', 'id', 'ticker', 'instrument'].includes(h)),
    section: first.findIndex(h => ['section', 'group'].includes(h)),
    pinned: first.findIndex(h => ['pinned', 'pin', 'starred', 'star'].includes(h)),
    flag: first.findIndex(h => ['flag', 'color', 'tag'].includes(h)),
    note: first.findIndex(h => ['note', 'notes', 'comment'].includes(h)),
  };
  const hasHeader = colIdx.symbol >= 0;
  const startRow = hasHeader ? 1 : 0;
  const symCol = hasHeader ? colIdx.symbol : 0;

  const symbols = [];
  const seen = new Set();
  const sections = [];
  const secByName = new Map();
  const secIdSet = new Set();
  const sectionOf = {};
  const pins = [];
  const flags = {};
  const notes = {};

  for (let i = startRow; i < table.length; i++) {
    const cells = table[i];
    const id = resolveImportedSymbol(cells[symCol] || '', lookup);
    if (!id) continue;
    if (!seen.has(id)) {
      seen.add(id);
      symbols.push(id);
    }
    if (colIdx.section >= 0) {
      const secName = cleanName(cells[colIdx.section], '');
      if (secName) {
        const key = secName.toLowerCase();
        let secId = secByName.get(key);
        if (!secId) {
          secId = nextId('sec', secIdSet);
          secIdSet.add(secId);
          secByName.set(key, secId);
          sections.push({ id: secId, name: secName });
        }
        sectionOf[id] = secId;
      }
    }
    if (colIdx.pinned >= 0) {
      const val = (cells[colIdx.pinned] || '').trim().toLowerCase();
      if (['1', 'true', 'yes', 'y', '★', 'pinned'].includes(val)) pins.push(id);
    }
    if (colIdx.flag >= 0) {
      const val = (cells[colIdx.flag] || '').trim().toLowerCase();
      if (FLAG_COLORS.includes(val)) flags[id] = val;
    }
    if (colIdx.note >= 0) {
      const note = cleanNote(cells[colIdx.note]);
      if (note) notes[id] = note;
    }
  }

  if (!symbols.length) return { ok: false, error: 'No valid symbols found in CSV file.' };
  return {
    ok: true,
    format: 'csv',
    lists: [{ name: listNameFromFilename(filename), symbols, sections, sectionOf }],
    builtinSections: null,
    pins: [...new Set(pins)],
    flags,
    notes,
    columns: null,
  };
}

function parseTextImport(text, filename, lookup) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const symbols = [];
  const seen = new Set();
  const sections = [];
  const secIdSet = new Set();
  const secByName = new Map();
  const sectionOf = {};
  let currentSecId = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    // Section header syntax: "###Section Name" or "# Section Name"
    const secMatch = line.match(/^#{1,3}\s*(.+)$/);
    if (secMatch) {
      const secName = cleanName(secMatch[1], '');
      if (secName) {
        const key = secName.toLowerCase();
        let secId = secByName.get(key);
        if (!secId) {
          secId = nextId('sec', secIdSet);
          secIdSet.add(secId);
          secByName.set(key, secId);
          sections.push({ id: secId, name: secName });
        }
        currentSecId = secId;
      }
      continue;
    }
    for (const part of line.split(/[\s,;]+/)) {
      const id = resolveImportedSymbol(part, lookup);
      if (!id) continue;
      if (!seen.has(id)) {
        seen.add(id);
        symbols.push(id);
      }
      if (currentSecId) sectionOf[id] = currentSecId;
    }
  }

  if (!symbols.length) return { ok: false, error: 'No valid symbols found in file.' };
  return {
    ok: true,
    format: 'txt',
    lists: [{ name: listNameFromFilename(filename), symbols, sections, sectionOf }],
    builtinSections: null,
    pins: [],
    flags: {},
    notes: {},
    columns: null,
  };
}

export function parseWatchlistImport(text, { filename = '', catalogRows = [] } = {}) {
  const raw = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!raw) return { ok: false, error: 'The selected file is empty.' };
  const lookup = buildCatalogLookup(catalogRows);
  const ext = (filename.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();

  let result;
  if (ext === 'json' || raw.startsWith('{') || raw.startsWith('[')) {
    result = parseJSONImport(raw, filename, lookup);
  } else if (ext === 'csv' || (!raw.startsWith('#') && raw.includes(',') && /\b(symbol|ticker|id)\b/i.test(raw.split(/\r?\n/, 1)[0] || ''))) {
    result = parseCSVImport(raw, filename, lookup);
  } else {
    result = parseTextImport(raw, filename, lookup);
  }

  if (!result.ok) return result;
  const totalSymbols = result.lists.reduce((sum, l) => sum + l.symbols.length, 0);
  const totalSections = result.lists.reduce((sum, l) => sum + l.sections.length, 0);
  return {
    ...result,
    summary: {
      lists: result.lists.length,
      symbols: totalSymbols,
      sections: totalSections,
      pins: result.pins.length,
      flags: Object.keys(result.flags).length,
      notes: Object.keys(result.notes).length,
    },
  };
}

export function applyWatchlistImport(state, parsed, { applyColumns = false } = {}) {
  if (!parsed?.ok) return state;
  const usedIds = new Set([BUILTIN_LIST_ALL, BUILTIN_LIST_FNO, ...state.lists.map(l => l.id)]);
  const usedNames = new Set(state.lists.map(l => l.name.toLowerCase()));
  const addedLists = [];

  for (const src of parsed.lists || []) {
    const id = nextId('list', usedIds);
    usedIds.add(id);
    let name = cleanName(src.name, 'Imported watchlist');
    if (usedNames.has(name.toLowerCase())) {
      let n = 2;
      while (usedNames.has(`${name} (${n})`.toLowerCase())) n++;
      name = cleanName(`${name} (${n})`, name);
    }
    usedNames.add(name.toLowerCase());
    addedLists.push({
      id,
      name,
      symbols: [...src.symbols],
      sections: src.sections.map(s => ({ ...s })),
      sectionOf: { ...src.sectionOf },
    });
  }

  const builtinSections = { ...state.builtinSections };
  if (parsed.builtinSections) {
    for (const bid of [BUILTIN_LIST_ALL, BUILTIN_LIST_FNO]) {
      const incoming = parsed.builtinSections[bid];
      if (!incoming) continue;
      const cur = builtinSections[bid] || { sections: [], sectionOf: {} };
      const secUsed = new Set(cur.sections.map(s => s.id));
      const secByName = new Map(cur.sections.map(s => [s.name.toLowerCase(), s.id]));
      const nextSections = [...cur.sections];
      const idRemap = new Map();
      for (const sec of incoming.sections) {
        const existingId = secByName.get(sec.name.toLowerCase());
        if (existingId) {
          idRemap.set(sec.id, existingId);
        } else {
          const newSid = secUsed.has(sec.id) ? nextId('sec', secUsed) : sec.id;
          secUsed.add(newSid);
          secByName.set(sec.name.toLowerCase(), newSid);
          nextSections.push({ id: newSid, name: sec.name });
          idRemap.set(sec.id, newSid);
        }
      }
      const nextSectionOf = { ...cur.sectionOf };
      for (const [symId, secId] of Object.entries(incoming.sectionOf)) {
        const mapped = idRemap.get(secId);
        if (mapped) nextSectionOf[symId] = mapped;
      }
      builtinSections[bid] = { sections: nextSections, sectionOf: nextSectionOf };
    }
  }

  const pins = [...new Set([...state.pins, ...(parsed.pins || [])])];
  const flags = { ...state.flags, ...(parsed.flags || {}) };
  const notes = { ...state.notes, ...(parsed.notes || {}) };
  const columns = applyColumns && parsed.columns ? normalizeColumns(parsed.columns) : state.columns;
  const activeListId = addedLists.length ? addedLists[0].id : state.activeListId;

  return {
    ...state,
    activeListId,
    lists: [...state.lists, ...addedLists],
    builtinSections,
    pins,
    flags,
    notes,
    columns,
    controls: addedLists.length && addedLists[0].sections.length
      ? { ...state.controls, groupBy: 'section' }
      : state.controls,
  };
}

export function safeDownloadName(name, ext) {
  const base = String(name || 'watchlist').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'watchlist';
  return `${base}.${ext}`;
}
