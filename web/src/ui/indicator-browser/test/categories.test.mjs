import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIndicatorCatalog, IndicatorFavourites, IndicatorTemplates } from '../index.js';
import { categories, categoryFor, registerCategory } from '../categories.js';
import { browserResults, recentWith } from '../results.js';

const catalog = buildIndicatorCatalog();

test('every study and registry entry has one explicit placement and counts reconcile', () => {
  const ids = Object.values(categories).flatMap(group => Object.values(group).flatMap(s => s.split(' ')));
  assert.equal(ids.length, new Set(ids).size);
  assert.deepEqual(new Set(ids), new Set(catalog.map(e => e.id)));
  const { rows, counts } = browserResults(catalog);
  assert.equal(new Set(rows.map(h => h.entry.key)).size, catalog.length);
  assert.equal([...counts.values()].slice(5).reduce((a, b) => a + b), catalog.length);
  assert.ok(counts.get('Strategies') > 0 && !counts.has('Other'));
});

test('group fallback, Other and registered strategies remain visible', () => {
  assert.equal(categoryFor({ id: 'new', group: 'Moving Averages' }).category, 'Trend');
  registerCategory('custom', 'Strategies');
  const { counts } = browserResults([{ id: 'new' }, { id: 'custom' }]);
  assert.equal(counts.get('Other'), 1);
  assert.equal(counts.get('Strategies'), 1);
});

test('search counts across categories, placement and index availability', () => {
  const result = browserResults(catalog, { query: 'rsi', position: 'pane' });
  assert.ok(result.counts.get('Momentum') >= 1);
  assert.ok(result.rows.every(h => h.entry.position === 'pane'));
  const index = browserResults(catalog, { availableOnly: true, symbol: { kind: 'INDEX' } });
  assert.ok(!index.rows.some(h => h.entry.id === 'cvd'));
  assert.ok(browserResults(catalog, { position: 'price' }).rows.every(h => h.entry.position !== 'pane'));
});

test('recent is unique, newest first and capped at ten, active studies and indicators stay distinct', () => {
  let recent = catalog.slice(0, 12).reduce((keys, e) => recentWith(keys, e.key), []);
  recent = recentWith(recent, 'study:cvd');
  const { rows } = browserResults(catalog, { tab: 'Recent', recent });
  assert.equal(rows.length, 10);
  assert.equal(rows[0].entry.key, 'study:cvd');
  const active = { studies: ['cvd'], indicators: [{ id: 'ema' }, { id: 'ema' }] };
  assert.deepEqual(browserResults(catalog, { tab: 'On this chart', active }).rows.map(h => h.entry.key), ['study:cvd', 'ind:ema']);
});

test('original favourites and templates storage keys still load', () => {
  const saved = { indicatorFavourites: ['study:svp'], indicatorBrowserTemplates: [{ name: 'Saved', indicators: [{ id: 'ema' }] }] };
  const storage = { get: key => saved[key] };
  assert.deepEqual(new IndicatorFavourites({ storage }).list(), ['study:svp']);
  assert.equal(new IndicatorTemplates({ storage }).list()[0].indicators[0].id, 'ema');
});

test('indicators and scripts the user made are grouped with the strategies', () => {
  const mine = [{ id: 'b', group: 'My scripts' }, { id: 'a', group: 'My indicators' }, { id: 'c', group: 'My scripts' }, { id: 'd', group: 'My indicators' }];
  const { rows, counts } = browserResults(mine);
  assert.equal(counts.get('Strategies'), 4);
  assert.ok(!counts.has('Other'));
  assert.deepEqual(rows.map(h => h.entry.id), ['a', 'd', 'b', 'c']);
});
