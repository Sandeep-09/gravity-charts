// Tests for custom/saved theme storage, JSON import/export, legacy state compatibility,
// and per-chart colour overrides (canvas swap/restore & DOM cell scoping).
import test from 'node:test';
import assert from 'node:assert/strict';
import { T, applyTheme, listThemes, themeRevision } from '../../../chart/theme.js';
import { resolveColor } from '../../../chart/theme-roles.js';
import {
  ThemeStore,
  cleanThemeName,
  sanitizeOverrides,
  sanitizeChartColors,
  readChartColors,
  writeChartColors,
} from '../store.js';
import {
  hasChartColors,
  resolveChartTokens,
  withChartTheme,
  applyChartCellColors,
} from '../per-chart.js';

function memoryStorage({ failWrite = false } = {}) {
  const map = new Map();
  return {
    map,
    get(k, d) { return map.has(k) ? structuredClone(map.get(k)) : d; },
    set(k, v) { if (failWrite) return false; map.set(k, structuredClone(v)); return true; },
  };
}

function mockRoot() {
  const vars = new Map();
  return {
    vars,
    dataset: {},
    style: {
      colorScheme: '',
      setProperty: (k, v) => vars.set(k, v),
      removeProperty: k => vars.delete(k),
    },
  };
}

test.afterEach(() => applyTheme('dark', null));

test('ThemeStore creates, updates, duplicates, renames, and deletes custom themes cleanly', () => {
  const mem = memoryStorage();
  const ts = new ThemeStore(mem);

  assert.deepEqual(ts.list(), []);
  assert.equal(ts.save({ name: '   ', base: 'dark', overrides: {} }).status, 'unnamed');

  const created = ts.save({
    name: '  Desk   Midnight  ',
    base: 'deep-harbor',
    overrides: { bg: '#0A1018', up: '#33CCFF', down: '#FF7744', invalidKey: '#123456', text: 'not-hex' },
  });
  assert.equal(created.ok, true);
  assert.equal(created.status, 'saved');
  assert.equal(created.theme.name, 'Desk Midnight');
  assert.equal(created.theme.id, 'custom:desk-midnight');
  assert.deepEqual(created.theme.overrides, { bg: '#0a1018', up: '#33ccff', down: '#ff7744' });
  assert.equal(created.theme.rev, 1);

  // Case-insensitive same-name save replaces and increments revision
  const updated = ts.save({
    name: 'desk midnight',
    base: 'deep-harbor',
    overrides: { bg: '#080e16', up: '#44ddff' },
  });
  assert.equal(updated.status, 'replaced');
  assert.equal(updated.theme.id, created.theme.id);
  assert.equal(updated.theme.rev, 2);
  assert.equal(ts.list().length, 1);

  // Duplicate built-in and custom themes
  const dup = ts.duplicate('clear-horizon', 'Morning Desk');
  assert.equal(dup.ok, true);
  assert.equal(dup.theme.base, 'clear-horizon');
  assert.equal(dup.theme.mode, 'light');
  assert.equal(ts.list().length, 2);

  // Rename rejects duplicates and succeeds on unique names
  assert.equal(ts.rename(dup.theme.id, 'DESK MIDNIGHT').status, 'duplicate');
  const ren = ts.rename(dup.theme.id, 'Morning Desk v2');
  assert.equal(ren.ok, true);
  assert.equal(ren.theme.name, 'Morning Desk v2');

  // Remove cleans up custom theme and any per-chart references to it
  ts.setChartColors('slot:0', { theme: created.theme.id, up: '#00ff88' });
  assert.equal(ts.remove(created.theme.id), true);
  assert.equal(ts.get(created.theme.id), null);
  assert.deepEqual(ts.getChartColors('slot:0'), { up: '#00ff88' });
  assert.equal(ts.remove('custom:nonexistent'), false);
});

test('ThemeStore handles storage failure, damaged data, and prototype-pollution keys safely', () => {
  const failing = new ThemeStore(memoryStorage({ failWrite: true }));
  assert.equal(failing.save({ name: 'Test', base: 'dark', overrides: {} }).status, 'failed');

  const broken = memoryStorage();
  broken.map.set('themes', {
    v: 1,
    saved: [null, { id: 'bad', name: 'X' }, { id: 'custom:ok', name: 'Valid', base: 'unknown', overrides: { bg: '#112233' } }],
    chartColors: { __proto__: { up: '#ffffff' }, 'ws0:0': { up: '#11aa55', bad: 'nope' } },
  });
  const ts = new ThemeStore(broken);
  assert.equal(ts.list().length, 1);
  assert.equal(ts.list()[0].base, 'dark');
  assert.deepEqual(ts.getChartColors('ws0:0'), { up: '#11aa55' });
  assert.equal(ts.setChartColors('__proto__', { up: '#ffffff' }), false);
  assert.equal(cleanThemeName('A'.repeat(80)).length, 40);
});

test('custom themes apply via applyTheme, expose in listThemes, and round-trip JSON export/import', () => {
  const ts = new ThemeStore(memoryStorage());
  const root = mockRoot();
  const saved = ts.save({
    name: 'Copper Mint',
    base: 'cobalt-signal',
    overrides: { bg: '#0c1118', up: '#3de0a8', down: '#f08256', text: '#eef4fa' },
  }).theme;

  assert.equal(listThemes(ts).length, 11);
  assert.equal(applyTheme(saved.id, root, ts), saved.id);
  assert.equal(T.bg, '#0c1118');
  assert.equal(T.up, '#3de0a8');
  assert.equal(T.down, '#f08256');
  assert.equal(resolveColor('theme:up'), '#3de0a8');
  assert.equal(root.dataset.theme, saved.id);
  assert.equal(root.vars.get('--bg'), '#0c1118');
  assert.equal(root.vars.get('--up-candle'), '#3de0a8');

  // Re-saving in place bumps rev -> canvas T.name changes so indicators know to recompute
  const oldCanvasName = T.name;
  ts.save({ id: saved.id, name: 'Copper Mint', base: 'cobalt-signal', overrides: { up: '#55f0b8' } });
  applyTheme(saved.id, root, ts);
  assert.notEqual(T.name, oldCanvasName);
  assert.equal(T.up, '#55f0b8');
  assert.equal(resolveColor('theme:up'), '#55f0b8');

  // JSON export / import round-trip
  const json = ts.exportTheme(saved.id);
  assert.ok(json.includes('"format": "gravity-theme"'));
  const ts2 = new ThemeStore(memoryStorage());
  const imported = ts2.importTheme(json);
  assert.equal(imported.ok, true);
  assert.equal(imported.theme.name, 'Copper Mint');
  assert.deepEqual(imported.theme.overrides, { up: '#55f0b8' });

  // Reject malformed JSON and wrong format
  assert.equal(ts2.importTheme('{bad json').status, 'invalid-json');
  assert.equal(ts2.importTheme('{"format":"other","name":"X"}').status, 'invalid-format');
});

test('per-chart colours sanitize, persist cleanly on chart.s, and keep existing layouts intact', () => {
  const chart = { root: 'NQ', tf: 300, type: 'candles', spacing: 6, studyInputs: { footprint: { rowTicks: 4 } } };
  assert.equal(readChartColors(chart), null);
  assert.equal(hasChartColors(chart.colors), false);

  writeChartColors(chart, { theme: 'warm-linen', up: '#0066AA', down: '#CC4400', junk: '#000' });
  assert.deepEqual(chart.colors, { theme: 'warm-linen', up: '#0066aa', down: '#cc4400' });
  assert.equal(hasChartColors(chart.colors), true);

  // JSON round-trip preserves chart settings and per-chart colours independently
  const state = { theme: 'dark', workspaces: [{ charts: [chart, { root: 'GC', tf: 60 }] }] };
  const restored = JSON.parse(JSON.stringify(state));
  assert.deepEqual(readChartColors(restored.workspaces[0].charts[0]), { theme: 'warm-linen', up: '#0066aa', down: '#cc4400' });
  assert.equal(readChartColors(restored.workspaces[0].charts[1]), null);
  assert.equal(restored.workspaces[0].charts[0].studyInputs.footprint.rowTicks, 4);

  // Clearing removes the colors property completely
  writeChartColors(chart, null);
  assert.equal('colors' in chart, false);
  assert.equal(sanitizeChartColors({ bg: 'invalid' }), null);
  assert.deepEqual(sanitizeOverrides({ grid: 'rgba(255,255,255,0.08)', bg: '#102030' }), {
    grid: 'rgba(255,255,255,0.08)',
    bg: '#102030',
  });
});

test('withChartTheme temporarily applies per-chart canvas & role colours and always restores T', () => {
  applyTheme('dark', null);
  const beforeBg = T.bg;
  const beforeUp = T.up;

  // Fast path: empty override leaves T and revision untouched
  const rev0 = themeRevision();
  const fastResult = withChartTheme(null, () => T.up);
  assert.equal(fastResult, beforeUp);
  assert.equal(themeRevision(), rev0);

  // Override chart colours: derived tokens (upVol, fpBuy, cvdUp) and theme roles follow automatically
  let seen = null;
  withChartTheme({ bg: '#081520', up: '#33b5e5', down: '#ff8800' }, () => {
    seen = {
      bg: T.bg,
      up: T.up,
      down: T.down,
      cvdUp: T.cvdUp,
      fpBuy: [...T.fpBuy],
      roleUp: resolveColor('theme:up'),
      roleDown: resolveColor('theme:down/50'),
    };
  });
  assert.equal(seen.bg, '#081520');
  assert.equal(seen.up, '#33b5e5');
  assert.equal(seen.down, '#ff8800');
  assert.equal(seen.cvdUp, '#33b5e5');
  assert.deepEqual(seen.fpBuy, [51, 181, 229]);
  assert.equal(seen.roleUp, '#33b5e5');
  assert.equal(seen.roleDown, 'rgba(255, 136, 0, 0.5)');

  // Global T and theme roles are restored cleanly after the callback
  assert.equal(T.bg, beforeBg);
  assert.equal(T.up, beforeUp);
  assert.equal(resolveColor('theme:up'), beforeUp);

  // Exception safety: T is restored even if rendering throws
  assert.throws(() => {
    withChartTheme({ theme: 'clear-horizon' }, () => {
      assert.equal(T.bg, '#fcfdff');
      throw new Error('boom');
    });
  }, /boom/);
  assert.equal(T.bg, beforeBg);
  assert.equal(T.up, beforeUp);
});

test('applyChartCellColors scopes CSS variables onto a single chart cell and clears cleanly', () => {
  applyTheme('dark', null);
  const cell = mockRoot();
  const applied = applyChartCellColors(cell, { theme: 'warm-linen', up: '#006688' });
  assert.equal(applied, true);
  assert.equal(cell.dataset.chartTheme, 'warm-linen');
  assert.equal(cell.dataset.chartColors, 'custom');
  assert.equal(cell.vars.get('--bg'), '#f8f5ef');
  assert.equal(cell.vars.get('--up-candle'), '#006688');

  const resolved = resolveChartTokens({ theme: 'warm-linen' }, 'dark');
  assert.equal(resolved.hasOverrides, true);
  assert.equal(resolved.mode, 'light');

  assert.equal(applyChartCellColors(cell, null), false);
  assert.equal(cell.vars.size, 0);
  assert.equal('chartTheme' in cell.dataset, false);
});
