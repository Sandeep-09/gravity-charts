import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_LIST_ALL,
  assignSymbolSection,
  createList,
  createSection,
  defaultWatchlistState,
  getSectionBucket,
  resizeColumn,
  setColumnVisible,
  setFlag,
  setNote,
  togglePin,
} from '../watchlist/state.js';
import {
  applyWatchlistImport,
  csvEscape,
  exportWatchlistCSV,
  exportWatchlistJSON,
  parseCSV,
  parseWatchlistImport,
  safeDownloadName,
} from '../watchlist/io.js';

const CATALOG = [
  { id: 'NQ', symbol: 'NQZ6', underlying: 'NQ', name: 'E-mini Nasdaq-100', kind: 'FUT', assetType: 'Futures', exchange: 'CME', sector: null, decimals: 2, ltp: 20150.25, chgPct: 0.75, dayVolume: 410000 },
  { id: 'EQ:RELIANCE', symbol: 'EQ:RELIANCE', underlying: 'RELIANCE', name: 'Reliance Industries, Ltd.', kind: 'EQ', assetType: 'Cash equity', exchange: 'NSE', sector: 'Energy', decimals: 2, ltp: 1320.5, chgPct: 1.55, dayVolume: 4200000 },
  { id: 'EQ:M&M', symbol: 'EQ:M&M', underlying: 'M&M', name: 'Mahindra & Mahindra', kind: 'EQ', assetType: 'Cash equity', exchange: 'NSE', sector: 'Auto', decimals: 2, ltp: 2980.0, chgPct: -0.42, dayVolume: 1850000 },
];

test('JSON export and import round-trips custom lists, sections, pins, flags, notes and columns', () => {
  let s = defaultWatchlistState();
  s = createList(s, 'Core Desk', { symbols: ['EQ:RELIANCE', 'NQ', 'EQ:M&M'] });
  const lid = s.activeListId;
  s = createSection(s, lid, 'Leaders');
  const secId = getSectionBucket(s, lid).sections[0].id;
  s = assignSymbolSection(s, lid, 'EQ:RELIANCE', secId);
  s = togglePin(s, 'EQ:RELIANCE');
  s = setFlag(s, 'NQ', 'amber');
  s = setNote(s, 'EQ:M&M', 'Support at 2950\nWatch volume');
  s = setColumnVisible(s, 'sector', true);
  s = resizeColumn(s, 'ltp', 88);

  const json = exportWatchlistJSON(s, { scope: 'active', now: Date.UTC(2026, 9, 26, 12, 0, 0) });
  const parsed = parseWatchlistImport(json, { filename: 'core-desk.json', catalogRows: CATALOG });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.format, 'json');
  assert.equal(parsed.summary.lists, 1);
  assert.equal(parsed.summary.symbols, 3);
  assert.equal(parsed.summary.sections, 1);
  assert.equal(parsed.summary.pins, 1);
  assert.equal(parsed.summary.flags, 1);
  assert.equal(parsed.summary.notes, 1);

  // Import into a fresh state (with applyColumns = true).
  const imported = applyWatchlistImport(defaultWatchlistState(), parsed, { applyColumns: true });
  assert.equal(imported.lists.length, 1);
  assert.equal(imported.lists[0].name, 'Core Desk');
  assert.deepEqual(imported.lists[0].symbols, ['EQ:RELIANCE', 'NQ', 'EQ:M&M']);
  assert.equal(imported.lists[0].sections[0].name, 'Leaders');
  assert.equal(imported.lists[0].sectionOf['EQ:RELIANCE'], imported.lists[0].sections[0].id);
  assert.deepEqual(imported.pins, ['EQ:RELIANCE']);
  assert.equal(imported.flags.NQ, 'amber');
  assert.equal(imported.notes['EQ:M&M'], 'Support at 2950\nWatch volume');
  assert.equal(imported.columns.find(c => c.id === 'sector').visible, true);
  assert.equal(imported.columns.find(c => c.id === 'ltp').width, 88);
  assert.equal(imported.controls.groupBy, 'section');

  // Re-importing into a state that already has 'Core Desk' disambiguates the list name cleanly.
  const twice = applyWatchlistImport(imported, parsed);
  assert.deepEqual(twice.lists.map(l => l.name), ['Core Desk', 'Core Desk (2)']);
});

test('CSV export escapes commas, quotes and newlines per RFC 4180 and round-trips cleanly', () => {
  assert.equal(csvEscape('plain'), 'plain');
  assert.equal(csvEscape('a,b'), '"a,b"');
  assert.equal(csvEscape('say "hi"'), '"say ""hi"""');
  assert.equal(csvEscape('line1\nline2'), '"line1\nline2"');

  let s = defaultWatchlistState();
  s = createSection(s, BUILTIN_LIST_ALL, 'Watch, Core');
  const secId = getSectionBucket(s, BUILTIN_LIST_ALL).sections[0].id;
  s = assignSymbolSection(s, BUILTIN_LIST_ALL, 'EQ:RELIANCE', secId);
  s = togglePin(s, 'EQ:RELIANCE');
  s = setFlag(s, 'EQ:RELIANCE', 'green');
  s = setNote(s, 'EQ:RELIANCE', 'Breakout "above" 1330,\nretest 1315');

  const csv = exportWatchlistCSV(CATALOG, { state: s, listId: BUILTIN_LIST_ALL });
  const rows = parseCSV('\uFEFF' + csv); // verify BOM handling too
  assert.equal(rows.length, 4); // header + 3 symbols
  assert.equal(rows[2][1], 'Reliance Industries, Ltd.');
  assert.equal(rows[2][2], 'Watch, Core');
  assert.equal(rows[2][11], 'Breakout "above" 1330,\nretest 1315');

  const parsed = parseWatchlistImport('\uFEFF' + csv, { filename: 'my-scan.csv', catalogRows: CATALOG });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.format, 'csv');
  assert.equal(parsed.lists[0].name, 'my-scan');
  assert.deepEqual(parsed.lists[0].symbols, ['NQ', 'EQ:RELIANCE', 'EQ:M&M']);
  assert.equal(parsed.lists[0].sections[0].name, 'Watch, Core');
  assert.deepEqual(parsed.pins, ['EQ:RELIANCE']);
  assert.equal(parsed.flags['EQ:RELIANCE'], 'green');
  assert.equal(parsed.notes['EQ:RELIANCE'], 'Breakout "above" 1330,\nretest 1315');
});

test('plain text import parses ###Section headers and resolves tickers, contracts and FUT aliases', () => {
  const txt = `###Index Futures\nNQZ6\n# Cash Equities\nNSE:RELIANCE, FUT:M&M\n`;
  const parsed = parseWatchlistImport(txt, { filename: 'morning.txt', catalogRows: CATALOG });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.format, 'txt');
  assert.deepEqual(parsed.lists[0].symbols, ['NQ', 'EQ:RELIANCE', 'EQ:M&M']);
  assert.deepEqual(parsed.lists[0].sections.map(s => s.name), ['Index Futures', 'Cash Equities']);
  const [s1, s2] = parsed.lists[0].sections;
  assert.equal(parsed.lists[0].sectionOf.NQ, s1.id);
  assert.equal(parsed.lists[0].sectionOf['EQ:RELIANCE'], s2.id);
  assert.equal(parsed.lists[0].sectionOf['EQ:M&M'], s2.id);
});

test('import rejects empty or malformed input with clear error messages and safeDownloadName sanitizes filenames', () => {
  assert.equal(parseWatchlistImport('   ').ok, false);
  assert.match(parseWatchlistImport('{bad json', { filename: 'x.json' }).error, /JSON/);
  assert.equal(parseWatchlistImport('{}', { filename: 'empty.json' }).ok, false);
  assert.equal(safeDownloadName('F&O Cash / Desk!', 'csv'), 'f-o-cash-desk.csv');
  assert.equal(safeDownloadName('   ', 'json'), 'watchlist.json');
});
