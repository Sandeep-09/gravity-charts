import test from 'node:test';
import assert from 'node:assert/strict';
import { repairState, openTabs, closeTab, openLayout, deleteLayout, duplicateLayout, findLayouts, exportLayout, parseLayoutFile, addLayout, saveTemplate, applyTemplate, deleteTemplate, viewState } from '../workspaces.js';

const ws = (id, name, root = 'NQ', extra = {}) => ({ id, name, layout: 'l1', active: 0, charts: [{ root, tf: 300, type: 'candles', indicators: [] }], ...extra });
const three = () => ({ workspaces: [ws(1, 'Nasdaq'), ws(2, 'Gold', 'GC'), ws(3, 'Nifty', 'NIFTY')], ws: 1, panels: [] });

test('a state saved by the last release is not changed', () => {
  const saved = { workspaces: [{ id: 1, name: 'Nasdaq', layout: 'l4', active: 2, charts: [{ root: 'NQ', tf: 60, grid: true, drawings: [{ id: 1, type: 'hline', pts: [{ t: 1, p: 2 }] }] }, { root: 'GC', tf: 300 }] }], ws: 0, tz: 'local', panels: ['watchlist', 'book'], syncCrosshair: true };
  assert.deepEqual(repairState(structuredClone(saved)), saved);
});
test('unknown panels are kept; broken values cannot stop startup', () => {
  const s = repairState({ workspaces: [null, ws(1, 'A'), { id: 1, name: 5, charts: 'x', active: -2 }], ws: 9, panels: ['book', 'from-the-future', 4, 'book'] });
  assert.deepEqual(s.panels, ['book', 'from-the-future']);
  assert.deepEqual(s.workspaces.map(w => [w.id, w.name, w.active, w.charts.length]), [[1, 'A', 0, 1], [2, 'Workspace 2', 0, 0]]);
  assert.equal(s.ws, 0);
  assert.deepEqual(repairState({ workspaces: [], panels: 'book' }).panels, []);
});
test('closing a tab keeps the layout and moves to the next tab', () => {
  const s = three();
  assert.equal(closeTab(s, 1), true);
  assert.equal(s.workspaces.length, 3); assert.equal(s.ws, 2);
  assert.deepEqual(openTabs(s).map(t => t.w.name), ['Nasdaq', 'Nifty']);
  assert.equal(closeTab(s, 2), true); assert.equal(s.ws, 0);
  assert.equal(closeTab(s, 0), false, 'the last tab stays');
  assert.equal(openLayout(s, 1), true);
  assert.deepEqual(openTabs(s).map(t => t.w.name), ['Nasdaq', 'Gold']); assert.equal(s.ws, 1);
});
test('pinned tabs come first and cannot be closed', () => {
  const s = three(); s.workspaces[2].pinned = true;
  assert.deepEqual(openTabs(s).map(t => t.i), [2, 0, 1]);
  assert.equal(closeTab(s, 2), false);
});
test('deleting keeps the shown layout, or shows another open one', () => {
  const s = three(); deleteLayout(s, 0);
  assert.equal(s.workspaces[s.ws].name, 'Gold');
  deleteLayout(s, 0); assert.equal(s.workspaces[s.ws].name, 'Nifty');
  assert.equal(deleteLayout(s, 0), false);
  const closed = three(); closed.workspaces[0].closed = true; closed.ws = 1; deleteLayout(closed, 1);
  assert.equal(closed.workspaces[closed.ws].name, 'Nifty');
  const onlyClosed = three(); onlyClosed.ws = 0; onlyClosed.workspaces[1].closed = onlyClosed.workspaces[2].closed = true; deleteLayout(onlyClosed, 0);
  assert.equal(onlyClosed.workspaces[onlyClosed.ws].name, 'Gold'); assert.equal('closed' in onlyClosed.workspaces[0], false);
});
test('a copy is separate, sits beside the original and is not pinned', () => {
  const s = three(); s.workspaces[0].pinned = true;
  assert.equal(duplicateLayout(s, 0), 1);
  assert.deepEqual(s.workspaces.map(w => w.name), ['Nasdaq', 'Nasdaq copy', 'Gold', 'Nifty']);
  assert.equal(s.workspaces[1].id, 4); assert.equal('pinned' in s.workspaces[1], false); assert.equal(s.workspaces[s.ws].name, 'Gold');
  s.workspaces[1].charts[0].tf = 60; assert.equal(s.workspaces[0].charts[0].tf, 300);
});
test('search covers names and symbols; favourites come first', () => {
  const s = three(); s.workspaces[2].favourite = true;
  assert.deepEqual(findLayouts(s).map(r => r.i), [2, 0, 1]);
  assert.deepEqual(findLayouts(s, 'gc').map(r => r.w.name), ['Gold']);
  assert.deepEqual(findLayouts(s, 'zzz'), []);
});
test('export then import gives the same charts', () => {
  const w = ws(7, 'Mine', 'NQ', { layout: 'g2x3', pinned: true, closed: true, sync: { symbol: true } });
  const file = exportLayout(w, 0);
  assert.equal(file.exportedAt, '1970-01-01T00:00:00.000Z'); assert.equal('id' in file.layout, false);
  const back = parseLayoutFile(JSON.stringify(file));
  assert.deepEqual(back, { name: 'Mine', layout: 'g2x3', active: 0, charts: w.charts, sync: { symbol: true, interval: false, time: false } });
  const s = three(); addLayout(s, back); assert.equal(s.workspaces[3].id, 4); assert.equal(s.ws, 3);
});
test('a bad file is refused with a reason; odd values in a good one are repaired', () => {
  const file = layout => JSON.stringify({ app: 'gravity', kind: 'layout', version: 1, layout });
  assert.throws(() => parseLayoutFile('{'), /not a layout file/);
  assert.throws(() => parseLayoutFile('{"a":1}'), /not a Gravity layout/);
  assert.throws(() => parseLayoutFile('null'), /not a Gravity layout/);
  assert.throws(() => parseLayoutFile(JSON.stringify({ app: 'gravity', kind: 'layout', version: 2, layout: {} })), /newer version/);
  assert.throws(() => parseLayoutFile(file({ charts: [] })), /no charts/);
  assert.throws(() => parseLayoutFile(file({ charts: Array(17).fill({ root: 'NQ' }) })), /up to 16/);
  assert.throws(() => parseLayoutFile(file({ charts: [{ root: '<img>' }] })), /valid symbol/);
  assert.throws(() => parseLayoutFile(file({ charts: [{ root: 'NQ' }] }), root => root !== 'NQ'), /does not serve NQ/);
  const w = parseLayoutFile(file({ layout: 'nope', active: 8, charts: [{ root: 'NQ', tf: -7, type: 'x', spacing: 9999, indicators: 'x', drawings: [{ type: 'image', src: 'https://example.com/a.png' }, { type: 'image', src: 'data:image/png;base64,AA' }] }] }));
  assert.equal(w.layout, 'l1'); assert.equal(w.active, 0);
  assert.deepEqual(w.charts[0], { root: 'NQ', tf: 300, type: 'candles', indicators: [], drawings: [{ type: 'image' }, { type: 'image', src: 'data:image/png;base64,AA' }] });
});
test('a template carries the look and leaves symbol, interval and drawings alone', () => {
  const s = three(), from = { root: 'NQ', tf: 60, type: 'line', grid: true, drawings: [1] };
  const t = saveTemplate(s, ' Clean ', from);
  assert.deepEqual(t, { id: 1, name: 'Clean', chart: { type: 'line', grid: true } });
  const to = { root: 'GC', tf: 900, type: 'candles', log: true, drawings: [2] }, same = to;
  applyTemplate(to, t);
  assert.equal(to, same); assert.deepEqual(to, { type: 'line', grid: true, root: 'GC', tf: 900, drawings: [2] });
  saveTemplate(s, 'Clean', { ...from, type: 'bars' });
  assert.deepEqual(s.chartTemplates.map(x => x.chart.type), ['bars']);
  deleteTemplate(s, s.chartTemplates[0].id); assert.deepEqual(s.chartTemplates, []);
});
test('the read-only view holds a separate copy of one layout', () => {
  const s = three(); s.panels = ['book']; const v = viewState(s, 2);
  assert.deepEqual([v.workspaces.length, v.workspaces[0].name, v.ws, v.panels.length], [1, 'Gold', 0, 0]);
  v.workspaces[0].charts[0].tf = 1; assert.equal(s.workspaces[1].charts[0].tf, 300);
  assert.equal(viewState(s, 99), null);
});

test('custom intervals, formulas and extra chart styles survive layout exchange', () => {
  for (const [root, tf, type] of [['NQ', 7, 'kagi'], ['GC', 'tick:100', 'pnf'], ['=NQ/GC', 5400, 'baseline']]) {
    const layout = ws(1, 'Custom', root);
    Object.assign(layout.charts[0], { tf, type });
    const [chart] = parseLayoutFile(JSON.stringify(exportLayout(layout))).charts;
    assert.deepEqual([chart.root, chart.tf, chart.type], [root, tf, type]);
  }
});
