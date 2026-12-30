import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_LIST_ALL,
  BUILTIN_LIST_FNO,
  COLUMN_BY_ID,
  COLUMN_DEFS,
  addSymbolToList,
  assignSymbolSection,
  clampColumnWidth,
  createList,
  createSection,
  defaultWatchlistState,
  deleteList,
  deleteSection,
  duplicateList,
  getSectionBucket,
  gridTemplateForColumns,
  mergeServerPins,
  moveColumnBy,
  moveSection,
  moveSymbolInList,
  normalizeWatchlistState,
  removeSymbolFromList,
  renameList,
  renameSection,
  reorderColumns,
  resetColumns,
  resetFilters,
  resizeColumn,
  setColumnVisible,
  setFilterMode,
  setFlag,
  setNote,
  setSortColumn,
  toggleGroupCollapsed,
  togglePin,
  visibleColumns,
} from '../watchlist/state.js';

test('migrates legacy cash controls and FUT/EQ pins cleanly without mutating inputs', () => {
  const legacyControls = { kind: 'EQ', search: 'bank', filter: 'Pinned', sort: 'ltp', direction: -1 };
  const legacyPins = ['FUT:M&M', 'EQ:M&M', 'EQ:SBIN', 'NQ', ''];
  const state = normalizeWatchlistState(null, { legacyControls, legacyPins });

  assert.equal(state.activeListId, BUILTIN_LIST_FNO);
  assert.equal(state.controls.search, 'bank');
  assert.equal(state.controls.filter, 'Pinned');
  assert.equal(state.controls.sort, 'ltp');
  assert.equal(state.controls.direction, -1);
  assert.deepEqual(state.pins, ['EQ:M&M', 'EQ:SBIN', 'NQ']);
  assert.equal(legacyControls.kind, 'EQ');
});

test('fresh state without legacy filters defaults to All markets with all standard columns', () => {
  const state = normalizeWatchlistState(null);
  assert.equal(state.activeListId, BUILTIN_LIST_ALL);
  assert.equal(state.columns.length, COLUMN_DEFS.length);
  assert.deepEqual(visibleColumns(state.columns).map(c => c.id), ['pin', 'flag', 'symbol', 'ltp', 'chgPct', 'dayVolume']);
});

test('saved v2 state normalizes corrupt values, unknown columns, and legacy FUT ids', () => {
  const saved = {
    version: 2,
    activeListId: 'non-existent',
    lists: [{ id: 'my-1', name: '  Swing   Desk  ', symbols: ['FUT:SBIN', 'EQ:SBIN', 'NQ'], sections: [{ id: 's1', name: 'Core' }], sectionOf: { 'FUT:SBIN': 's1', 'EQ:MISSING': 's1' } }],
    pins: ['FUT:TCS', 'EQ:TCS'],
    flags: { 'FUT:SBIN': 'green', 'EQ:BAD': 'neon-pink' },
    notes: { 'FUT:SBIN': '  line1\r\nline2  ', 'EQ:EMPTY': '   ' },
    columns: [{ id: 'symbol', visible: false, width: 10 }, { id: 'unknown', visible: true, width: 999 }],
    controls: { filter: 'Most active', sort: 'symbol', direction: 1, groupBy: 'invalid' },
  };
  const state = normalizeWatchlistState(saved);
  assert.equal(state.activeListId, BUILTIN_LIST_ALL);
  assert.equal(state.lists[0].name, 'Swing Desk');
  assert.deepEqual(state.lists[0].symbols, ['EQ:SBIN', 'NQ']);
  assert.deepEqual(state.lists[0].sectionOf, { 'EQ:SBIN': 's1' });
  assert.deepEqual(state.pins, ['EQ:TCS']);
  assert.deepEqual(state.flags, { 'EQ:SBIN': 'green' });
  assert.deepEqual(state.notes, { 'EQ:SBIN': 'line1\nline2' });
  // Required symbol column stays visible and clamped to minWidth (96).
  const symCol = state.columns.find(c => c.id === 'symbol');
  assert.equal(symCol.visible, true);
  assert.equal(symCol.width, COLUMN_BY_ID.symbol.minWidth);
  assert.equal(state.columns.length, COLUMN_DEFS.length);
  assert.equal(state.controls.sort, 'dayVolume');
  assert.equal(state.controls.direction, -1);
  assert.equal(state.controls.groupBy, 'none');
});

test('custom list CRUD: create, rename, add/remove/move symbols, duplicate, delete', () => {
  let s = defaultWatchlistState();
  s = createList(s, 'Breakouts', { symbols: ['EQ:RELIANCE', 'FUT:TCS', 'NQ'] });
  const id = s.activeListId;
  assert.equal(s.lists.length, 1);
  assert.deepEqual(s.lists[0].symbols, ['EQ:RELIANCE', 'EQ:TCS', 'NQ']);

  s = renameList(s, id, 'Momentum');
  assert.equal(s.lists[0].name, 'Momentum');
  // Built-in list cannot be renamed or deleted.
  assert.strictEqual(renameList(s, BUILTIN_LIST_ALL, 'Hacked'), s);
  assert.strictEqual(deleteList(s, BUILTIN_LIST_ALL), s);

  s = addSymbolToList(s, id, 'GC');
  assert.deepEqual(s.lists[0].symbols, ['EQ:RELIANCE', 'EQ:TCS', 'NQ', 'GC']);
  s = moveSymbolInList(s, id, 'GC', 1);
  assert.deepEqual(s.lists[0].symbols, ['EQ:RELIANCE', 'GC', 'EQ:TCS', 'NQ']);

  s = removeSymbolFromList(s, id, 'EQ:TCS');
  assert.deepEqual(s.lists[0].symbols, ['EQ:RELIANCE', 'GC', 'NQ']);

  s = duplicateList(s, id);
  assert.equal(s.lists.length, 2);
  assert.equal(s.lists[1].name, 'Momentum copy');
  assert.deepEqual(s.lists[1].symbols, ['EQ:RELIANCE', 'GC', 'NQ']);

  const dupId = s.activeListId;
  s = deleteList(s, dupId);
  assert.equal(s.lists.length, 1);
  assert.equal(s.activeListId, BUILTIN_LIST_ALL);
});

test('sections work in both custom and built-in lists, and deleting a section preserves symbols', () => {
  let s = defaultWatchlistState();
  s = createSection(s, BUILTIN_LIST_ALL, 'Indices');
  s = createSection(s, BUILTIN_LIST_ALL, 'Futures');
  let bucket = getSectionBucket(s, BUILTIN_LIST_ALL);
  assert.deepEqual(bucket.sections.map(x => x.name), ['Indices', 'Futures']);

  const [sec1, sec2] = bucket.sections;
  s = assignSymbolSection(s, BUILTIN_LIST_ALL, 'NQ', sec2.id);
  s = renameSection(s, BUILTIN_LIST_ALL, sec2.id, 'CME Futures');
  s = moveSection(s, BUILTIN_LIST_ALL, sec2.id, -1);
  bucket = getSectionBucket(s, BUILTIN_LIST_ALL);
  assert.deepEqual(bucket.sections.map(x => x.name), ['CME Futures', 'Indices']);
  assert.equal(bucket.sectionOf.NQ, sec2.id);

  s = deleteSection(s, BUILTIN_LIST_ALL, sec2.id);
  bucket = getSectionBucket(s, BUILTIN_LIST_ALL);
  assert.deepEqual(bucket.sections.map(x => x.name), ['Indices']);
  assert.equal(bucket.sectionOf.NQ, undefined);

  // Also test on a custom list: deleting section must NOT remove the symbol from list.symbols.
  s = createList(s, 'Desk', { symbols: ['EQ:SBIN', 'EQ:INFY'] });
  const lid = s.activeListId;
  s = createSection(s, lid, 'Banks');
  const bid = getSectionBucket(s, lid).sections[0].id;
  s = assignSymbolSection(s, lid, 'EQ:SBIN', bid);
  s = deleteSection(s, lid, bid);
  assert.deepEqual(s.lists[0].symbols, ['EQ:SBIN', 'EQ:INFY']);
  assert.deepEqual(s.lists[0].sectionOf, {});
});

test('pins, server pin merge, flags, notes and collapse state behave deterministically', () => {
  let s = defaultWatchlistState();
  s = togglePin(s, 'NQ');
  s = togglePin(s, 'FUT:SBIN');
  assert.deepEqual(s.pins, ['NQ', 'EQ:SBIN']);

  // Server adds EQ:TCS and removes EQ:SBIN; non-stock pin NQ is preserved.
  s = mergeServerPins(s, ['EQ:TCS'], ['EQ:SBIN']);
  assert.deepEqual(s.pins, ['NQ', 'EQ:TCS']);

  s = setFlag(s, 'EQ:TCS', 'blue');
  assert.equal(s.flags['EQ:TCS'], 'blue');
  s = setFlag(s, 'EQ:TCS', 'invalid');
  assert.equal(s.flags['EQ:TCS'], undefined);

  s = setNote(s, 'NQ', '  Watch 30100 resistance  ');
  assert.equal(s.notes.NQ, 'Watch 30100 resistance');
  s = setNote(s, 'NQ', '   ');
  assert.equal(s.notes.NQ, undefined);

  s = toggleGroupCollapsed(s, BUILTIN_LIST_ALL, 'venue', 'CME');
  assert.equal(s.collapsedGroups['all|venue|CME'], true);
  s = toggleGroupCollapsed(s, BUILTIN_LIST_ALL, 'venue', 'CME');
  assert.equal(s.collapsedGroups['all|venue|CME'], undefined);
});

test('column visibility, resizing clamping, drag reorder, keyboard move and CSS grid math', () => {
  let s = defaultWatchlistState();
  // Hand-worked default visible columns:
  // pin(22) + flag(20) + symbol(112) + ltp(68) + chgPct(62) + dayVolume(60) = 344
  // 5 gaps * 5px = 25, padding = 16 => minWidth = 344 + 25 + 16 = 385
  const grid = gridTemplateForColumns(s.columns);
  assert.equal(grid.minWidth, 385);
  assert.equal(grid.template, '22px 20px minmax(112px, 1fr) 68px 62px 60px');

  // Required column cannot be hidden.
  s = setColumnVisible(s, 'symbol', false);
  assert.equal(s.columns.find(c => c.id === 'symbol').visible, true);

  // Enable sector and clamp resize widths.
  s = setColumnVisible(s, 'sector', true);
  assert.equal(clampColumnWidth('ltp', 12), COLUMN_BY_ID.ltp.minWidth);
  assert.equal(clampColumnWidth('ltp', 999), COLUMN_BY_ID.ltp.maxWidth);
  s = resizeColumn(s, 'ltp', 90);
  assert.equal(s.columns.find(c => c.id === 'ltp').width, 90);

  // Drag reorder dayVolume before ltp.
  s = reorderColumns(s, 'dayVolume', 'ltp');
  const visIds = visibleColumns(s.columns).map(c => c.id);
  assert.ok(visIds.indexOf('dayVolume') < visIds.indexOf('ltp'));

  // Keyboard move column by -1.
  const beforeIdx = s.columns.findIndex(c => c.id === 'dayVolume');
  s = moveColumnBy(s, 'dayVolume', -1);
  assert.equal(s.columns.findIndex(c => c.id === 'dayVolume'), beforeIdx - 1);

  // Reset restores defaults.
  s = resetColumns(s);
  assert.equal(gridTemplateForColumns(s.columns).minWidth, 385);
});

test('sort toggle and filter reset update controls cleanly', () => {
  let s = defaultWatchlistState();
  s = setSortColumn(s, 'chgPct');
  assert.equal(s.controls.sort, 'chgPct');
  assert.equal(s.controls.direction, -1);
  s = setSortColumn(s, 'chgPct');
  assert.equal(s.controls.direction, 1);

  s = setFilterMode(s, 'Most active');
  assert.equal(s.controls.sort, 'dayVolume');
  assert.equal(s.controls.direction, -1);

  s = { ...s, controls: { ...s.controls, search: 'abc', venueFilter: 'CME', flagFilter: 'red' } };
  s = resetFilters(s);
  assert.equal(s.controls.search, '');
  assert.equal(s.controls.filter, 'All');
  assert.equal(s.controls.venueFilter, 'All');
  assert.equal(s.controls.flagFilter, null);
});
