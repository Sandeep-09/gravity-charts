import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CommandSearch,
  RecentCommands,
  parseQuery,
  scoreCommand,
  subsequenceScore,
} from '../search.js';
import { ShortcutManager } from '../shortcuts.js';
import { commandRowHTML } from '../palette.js';

function memoryStore(initial = null, ok = true) {
  let raw = initial == null ? null : JSON.stringify(initial);
  return {
    get() { return raw == null ? null : JSON.parse(raw); },
    set(_, v) { if (ok) raw = JSON.stringify(v); return ok; },
  };
}

test('parseQuery extracts category prefixes and normalizes query text', () => {
  assert.deepEqual(parseQuery('  NQ  '), { category: null, text: 'nq', raw: '  NQ  ' });
  assert.deepEqual(parseQuery('$NQ'), { category: 'symbol', text: 'nq', raw: '$NQ' });
  assert.deepEqual(parseQuery('~rsi'), { category: 'indicator', text: 'rsi', raw: '~rsi' });
  assert.deepEqual(parseQuery('/trend line'), { category: 'tool', text: 'trend line', raw: '/trend line' });
  assert.deepEqual(parseQuery('@four'), { category: 'layout', text: 'four', raw: '@four' });
  assert.deepEqual(parseQuery('>light   theme'), { category: 'setting', text: 'light theme', raw: '>light   theme' });
  assert.deepEqual(parseQuery('ind: bollinger'), { category: 'indicator', text: 'bollinger', raw: 'ind: bollinger' });
  assert.deepEqual(parseQuery('   '), { category: null, text: '', raw: '   ' });
});

test('subsequenceScore matches hand-worked boundary and consecutive calculations', () => {
  // 'tl' in 'trend line': 't'@0 (boundary #1), 'l'@6 (boundary #2), 0 consecutive -> 15 + 0 + 6 = 21
  assert.equal(subsequenceScore('tl', 'trend line'), 21);
  // 'bb' in 'bollinger bands': 'b'@0 (boundary #1), 'b'@10 (boundary #2), 0 consecutive -> 15 + 0 + 6 = 21
  assert.equal(subsequenceScore('bb', 'bollinger bands'), 21);
  // 'tre' in 'trend line': 't'@0 (boundary #1), 'r'@1 (cons #1), 'e'@2 (cons #2) -> 15 + 4 + 3 = 22
  assert.equal(subsequenceScore('tre', 'trend line'), 22);
  // Always capped at 39 (strictly below substring 45)
  assert.equal(subsequenceScore('abcdefghijkl', 'abcdefghijkl'), 39);
  // Non-subsequence returns 0
  assert.equal(subsequenceScore('zx', 'trend line'), 0);
});

test('scoreCommand produces hand-worked scores and ranks exact > prefix > word > substring > fuzzy', () => {
  const rsi = { id: 'rsi', category: 'indicator', title: 'RSI', subtitle: 'Momentum', keywords: ['overbought'] };
  const rsiSmooth = { id: 'stochrsi', category: 'indicator', title: 'Stochastic RSI', subtitle: 'Momentum', keywords: [] };
  const trend = { id: 'trend', category: 'tool', title: 'Trend Line', subtitle: 'Drawing tool', keywords: ['line'] };

  // Exact match on title 'rsi': term=100 + full-query exact bonus=50 -> 150
  assert.equal(scoreCommand('rsi', rsi), 150);
  // Recent rank 0 adds +12 -> 162; rank 2 adds +8 -> 158
  assert.equal(scoreCommand('rsi', rsi, { recentRank: 0 }), 162);
  assert.equal(scoreCommand('rsi', rsi, { recentRank: 2 }), 158);
  // Word-boundary prefix 'rsi' in 'Stochastic RSI': term=65, no full-query prefix bonus -> 65
  assert.equal(scoreCommand('rsi', rsiSmooth), 65);
  // Prefix 'tre' on 'Trend Line': term=80 + full-query prefix bonus=20 -> 100
  assert.equal(scoreCommand('tre', trend), 100);
  // Subsequence 'tl' on 'Trend Line': 21
  assert.equal(scoreCommand('tl', trend), 21);
  // Multi-token 'trend line' where id='trend': 'trend' id-exact(96) + 'line' title-wordPrefix(65) + full exact(50) = 211
  assert.equal(scoreCommand('trend line', trend), 211);
  // Multi-token when id does not match first term: 'trend' title-prefix(80) + 'line' title-wordPrefix(65) + full exact(50) = 195
  assert.equal(scoreCommand('trend line', { ...trend, id: 'tool_tl' }), 195);
  // Missing token fails completely
  assert.equal(scoreCommand('trend missing', trend), 0);
});

test('RecentCommands deduplicates, caps length and persists via storage', () => {
  const storage = memoryStore();
  const recents = new RecentCommands({ storage, max: 3 });

  recents.record({ id: 'NQ', category: 'symbol', title: 'NQ' }, 100);
  recents.record({ id: 'rsi', category: 'indicator', title: 'RSI' }, 200);
  recents.record({ id: 'trend', category: 'tool', title: 'Trend Line' }, 300);
  recents.record({ id: 'l4', category: 'layout', title: 'Four charts' }, 400);
  // Max 3 drops oldest ('NQ')
  assert.deepEqual(recents.list().map(r => r.id), ['l4', 'trend', 'rsi']);

  // Re-recording an existing item moves it to index 0 without duplicating
  recents.record({ id: 'rsi', category: 'indicator', title: 'RSI' }, 500);
  assert.deepEqual(recents.list().map(r => r.id), ['rsi', 'l4', 'trend']);
  assert.equal(recents.rankOf({ id: 'rsi', category: 'indicator' }), 0);
  assert.equal(recents.rankOf({ id: 'trend', category: 'tool' }), 2);

  recents.clear();
  assert.deepEqual(recents.list(), []);
});

test('CommandSearch aggregates providers, resolves shortcuts, tracks recents and blocks disabled runs', () => {
  const storage = memoryStore();
  const recents = new RecentCommands({ storage });
  const shortcuts = new ShortcutManager({
    storage: memoryStore(),
    actions: [{ id: 'tool.trend', label: 'Trend Line', defaultChord: 'Alt+T' }],
  });
  shortcuts.setChord('tool.trend', 'Alt+L');

  const executed = [];
  const search = new CommandSearch({
    recents,
    shortcuts,
    providers: {
      symbols: () => [
        { id: 'NQ', title: 'NQ · E-mini Nasdaq-100', subtitle: 'CME', run: () => executed.push('NQ') },
        { id: 'GC', title: 'GC · Gold', subtitle: 'COMEX', run: () => executed.push('GC') },
      ],
      indicators: () => [
        { id: 'rsi', title: 'RSI', subtitle: 'Momentum', run: () => executed.push('rsi') },
        { id: 'cvd', title: 'CVD', subtitle: 'Order Flow', disabled: true, disabledReason: 'Index has price only.', run: () => executed.push('cvd') },
      ],
      tools: () => [
        { id: 'trend', title: 'Trend Line', subtitle: 'Lines', shortcutId: 'tool.trend', run: () => executed.push('trend') },
      ],
      layouts: () => [
        { id: 'l4', title: 'Four charts', subtitle: 'Grid layout', run: () => executed.push('l4') },
      ],
      settings: () => [
        { id: 'theme', title: 'Switch to Light theme', subtitle: 'Appearance', run: () => executed.push('theme') },
      ],
    },
  });

  // Failing provider never breaks other providers
  search.addProvider('setting', () => { throw new Error('broken provider'); });

  // Shortcut override flows directly into search result
  const toolRes = search.search('/trend');
  assert.equal(toolRes.effectiveCategory, 'tool');
  assert.equal(toolRes.items.length, 1);
  assert.equal(toolRes.items[0].shortcut, 'Alt+L');

  // Execute records into recents and fires callback
  const ok = search.execute(toolRes.items[0]);
  assert.equal(ok.ok, true);
  assert.deepEqual(executed, ['trend']);

  // Empty query surfaces live recent item first
  const empty = search.search('');
  assert.equal(empty.recents.length, 1);
  assert.equal(empty.recents[0].id, 'trend');
  assert.equal(empty.items[0].id, 'trend');

  // Disabled item refuses execution and does not record into recents
  const cvdItem = search.search('~cvd').items[0];
  const blocked = search.execute(cvdItem);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'Index has price only.');
  assert.deepEqual(executed, ['trend']);

  // Category prefix filters cleanly
  assert.deepEqual(search.search('@four').items.map(i => i.id), ['l4']);
  assert.deepEqual(search.search('>light').items.map(i => i.id), ['theme']);
});

test('commandRowHTML escapes HTML in titles, subtitles, badges and disabled reasons', () => {
  const html = commandRowHTML({
    id: 'xss',
    category: 'setting',
    title: '<script>alert(1)</script>',
    subtitle: '<b>sub</b>',
    badge: '<i>tag</i>',
    disabled: true,
    disabledReason: '<img src=x>',
    shortcut: 'Mod+K',
  }, { active: true, index: 0, mac: false });
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /&lt;img src=x&gt;/);
  assert.match(html, /aria-disabled="true"/);
});
