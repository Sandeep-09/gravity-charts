// The drawing manager with several charts: shared drawings, copies, undo, magnet, Shift and strokes.
// One pixel is one second across and one point down, so y 20 is price 280.
import test from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => { mem.set(k, String(v)); } };
const { Drawings } = await import('../drawings/manager.js');
const { defaultItem } = await import('../drawings/types.js');
const { loadSets } = await import('../drawings/transfer.js');

// layouts: [['NQ', 'NQ'], ['NQ']] is a two-chart layout on screen and a second layout that is not
function desk(layouts) {
  const state = { workspaces: layouts.map(roots => ({ charts: roots.map(root => ({ root, tf: 300 })) })) };
  const app = { tool: 'cursor', magnet: false, state, tz: 'UTC', charts: [], undo: [],
    setTool(t) { this.tool = t; }, emit() {},
    recordDrawing(ch, before, after, root) { this.undo.push({ ch, before, after, root }); } };
  for (const s of state.workspaces[0].charts) open(app, s);
  return { app, state, charts: app.charts, m: app.charts.map(c => c.drawings) };
}
function open(app, s) {
  const ch = { app, s, panes: [{ top: 0, h: 200 }], plotW: 500, plotH: 250, tick: 0.25, decimals: 2, spacing: 10,
    bars: [{ t: 20000, o: 270, h: 285, l: 262, c: 280 }], meta: {},
    timeAtX: x => x * 1000, xAtTime: t => t / 1000, vAtY: (p, y) => 300 - y, py: p => 300 - p, idxAtX: x => x / 10 - 2,
    invalidate() {}, emit() {} };
  ch.drawings = new Drawings(ch); app.charts.push(ch); ch.drawings.load();
  return ch;
}
const pts = [{ t: 20000, p: 280 }, { t: 120000, p: 180 }];
const box = (extra = {}) => ({ ...defaultItem('rect', structuredClone(pts)), ...extra });
const drag = (m, points, e = {}) => {
  m.onDown({ x: points[0][0], y: points[0][1] }, e);
  for (const [x, y] of points.slice(1)) m.onMove({ x, y }, e);
  const [x, y] = points[points.length - 1]; m.onUp({ x, y }, e);
};

test('a shared drawing appears, moves, and is deleted and undone on every chart it reaches', () => {
  const { app, state, m: [a, b] } = desk([['NQ', 'NQ'], ['NQ']]);
  const far = state.workspaces[1].charts[0];
  a.add(box()); assert.equal(b.items.length, 0);
  a.setScope(a.sel, 'all');
  assert.equal(b.items.length, 1); assert.equal(far.drawingsBySymbol.NQ.length, 1); assert.notEqual(b.items[0], a.items[0]);
  drag(b, [[60, 60], [80, 65]]);
  assert.deepEqual(a.items[0].pts, [{ t: 40000, p: 275 }, { t: 140000, p: 175 }]); assert.equal(a.sel, a.items[0]);
  assert.deepEqual(far.drawings[0].pts, a.items[0].pts);
  const move = app.undo.pop(); move.ch.drawings.applyJSON(move.before, move.root);
  assert.deepEqual(a.items[0].pts, pts); assert.deepEqual(far.drawings[0].pts, pts);
  b.select(b.items[0]); b.deleteSelected();
  assert.deepEqual([a.items.length, far.drawings.length], [0, 0]);
  const del = app.undo.pop(); del.ch.drawings.applyJSON(del.before, del.root);
  assert.deepEqual([a.items.length, b.items.length, far.drawings.length], [1, 1, 1]);
  assert.equal(app.undo.length, 2); // add and share: the other charts record nothing
});

test('layout scope stops at the layout, and going back to one chart keeps it only there', () => {
  const { app, state, m: [a, b] } = desk([['NQ', 'NQ'], ['NQ']]);
  a.add(box()); a.setScope(a.sel, 'layout');
  open(app, state.workspaces[1].charts[0]); assert.equal(app.charts[2].drawings.items.length, 0);
  b.setScope(b.items[0], 'chart');
  assert.equal(a.items.length, 0); assert.equal(b.items.length, 1); assert.equal('scope' in b.items[0], false);
});

test('a layout opened later shows shared drawings without an undo step', () => {
  const { app, state, m: [a] } = desk([['NQ'], ['GC']]);
  a.add(box()); a.setScope(a.sel, 'all'); const steps = app.undo.length;
  const later = open(app, state.workspaces[1].charts[0]); assert.equal(later.drawings.items.length, 0);
  later.s.root = 'NQ'; later.drawings.load(); assert.equal(later.drawings.items.length, 1);
  assert.equal(app.undo.length, steps);
});

test('uploaded pictures cannot be shared', () => {
  const { m: [a, b] } = desk([['NQ', 'NQ']]);
  a.add({ ...defaultItem('image', structuredClone(pts)), src: 'data:image/png;base64,AAAA' });
  assert.equal(a.setScope(a.sel, 'all'), false); assert.equal(b.items.length, 0);
});

test('copy to another chart, paste beside the original, and duplicate are one undo step each', () => {
  const { app, m: [a, b] } = desk([['NQ', 'NQ']]);
  a.add(box({ locked: true, folder: 'Plan' })); app.undo.length = 0;
  a.copyTo(app.charts[1]); assert.deepEqual(b.items[0].pts, pts); assert.equal(b.items[0].locked, false);
  assert.equal(a.copy(), true); a.paste();
  assert.deepEqual(a.items[1].pts, [{ t: 36000, p: 264 }, { t: 136000, p: 164 }]);
  a.paste(); assert.deepEqual(a.items[2].pts[0], { t: 52000, p: 248 });
  assert.equal(app.undo.length, 3); assert.equal(a.items[2].folder, 'Plan');
});

test('order, folders and sets change the saved list in one step', () => {
  const { app, m: [a] } = desk([['NQ']]);
  a.add(box({ name: 'A' })); a.add(box({ name: 'B' })); const [A, B] = a.items; app.undo.length = 0;
  a.order(A, 'front'); assert.deepEqual(a.items, [B, A]); assert.equal(a.hit({ x: 60, y: 60 }).item, A);
  a.setFolder([A, B], ' Levels '); assert.deepEqual(a.folders(), ['Levels']);
  a.setFolderFlag('Levels', 'hidden', true); assert.ok(a.items.every(d => d.hidden));
  assert.equal(a.saveSet('Morning'), true); assert.equal(app.undo.length, 3);
  a.deleteFolder('Levels'); assert.equal(a.items.length, 0);
  a.add(box({ name: 'own' })); a.add(box({ name: 'shared', scope: 'all' }));
  a.insert(loadSets()[0], { replace: true });
  assert.deepEqual(a.items.map(d => d.name), ['shared', 'B', 'A']);
});

test('reversing respects locks', () => {
  const { app, m: [a] } = desk([['NQ']]);
  a.add(defaultItem('longPosition', [{ t: 1, p: 100 }, { t: 2, p: 110 }, { t: 2, p: 95 }]));
  app.lockDrawings = true; assert.equal(a.reverse(a.sel), false);
  app.lockDrawings = false; assert.equal(a.reverse(a.sel), true); assert.deepEqual(a.sel.pts.map(p => p.p), [100, 90, 105]);
});

test('the stats label counts price, ticks and bars', () => {
  const { m: [a] } = desk([['NQ']]);
  a.add(defaultItem('trend', structuredClone(pts))); const plain = a.buildItem(a.sel).length;
  a.toggleStats(a.sel);
  // 180 - 280 = -100 points, 400 ticks of 0.25, 100 px at 10 px a bar
  assert.equal(a.buildItem(a.sel).at(-1).text, '-100.00 · -400t · 10 bars');
  a.toggleStats(a.sel); assert.equal(a.buildItem(a.sel).length, plain); assert.equal('stats' in a.sel, false);
});

test('the weak magnet needs 12 px, the strong one always takes the nearest candle price', () => {
  const { app, m: [a] } = desk([['NQ']]);
  // the candle's high 285 is at y 15 and its low 262 at y 38
  assert.equal(a.toPt(20, 60).p, 240);
  app.magnet = 'weak'; assert.equal(a.toPt(20, 50).p, 262); assert.equal(a.toPt(20, 51).p, 249);
  app.magnet = 'strong'; assert.equal(a.toPt(20, 150).p, 262);
});

test('Shift draws 45 degree lines and squares by drag and by clicks, whatever the magnet says', () => {
  const { app, m: [a] } = desk([['NQ']]); app.magnet = 'strong'; const e = { shiftKey: true };
  app.tool = 'rect'; drag(a, [[20, 20], [80, 50]], e);
  assert.deepEqual(a.sel.pts, [{ t: 20000, p: 280 }, { t: 80000, p: 220 }]);
  app.magnet = false; app.tool = 'trend';
  a.onDown({ x: 100, y: 100 }, {}); a.onUp({ x: 100, y: 100 }); a.onHover({ x: 150, y: 104 }, e); assert.equal(a.creating.live.p, 200);
  a.onDown({ x: 150, y: 104 }, e); assert.equal(a.sel.pts[1].p, 200);
});

test('Shift on a rectangle corner keeps it square', () => {
  const { m: [a] } = desk([['NQ']]); a.add(box());
  drag(a, [[120, 120], [70, 40]], { shiftKey: true });
  assert.deepEqual(a.sel.pts, [{ t: 20000, p: 280 }, { t: 70000, p: 230 }]);
});

test('Shift held for the quick measure leaves it free, and a selected handle still resizes', () => {
  const { app, m: [a] } = desk([['NQ']]); app._shiftMeasure = true; app.tool = 'measure';
  drag(a, [[200, 20], [260, 30]], { shiftKey: true }); assert.deepEqual(a.measure.pts[1], { t: 260000, p: 270 });
  a.measure = null; a.add(box()); app.tool = 'measure';
  a.onDown({ x: 120, y: 120 }, { shiftKey: true }); assert.equal(a.drag.kind, 'handle');
});

test('stay in drawing mode keeps the tool after each drawing', () => {
  const { app, m: [a] } = desk([['NQ']]); app.stayInDrawMode = true; app.tool = 'trend';
  drag(a, [[20, 20], [80, 50]]); drag(a, [[120, 20], [180, 50]]);
  assert.equal(a.items.length, 2); assert.equal(app.tool, 'trend');
});

test('holding a pencil stroke still gives a clean line; moving on returns to freehand', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { app, m: [a] } = desk([['NQ']]); app.stayInDrawMode = true; app.tool = 'pencil';
  const stroke = () => { a.onDown({ x: 20, y: 20 }, {}); a.onMove({ x: 70, y: 23 }, {}); a.onMove({ x: 120, y: 21 }, {}); };
  stroke(); a.onUp({ x: 120, y: 21 }); assert.equal(a.sel.type, 'pencil');
  stroke(); t.mock.timers.tick(449); assert.ok(!a.creating.clean); t.mock.timers.tick(1);
  assert.equal(a.creating.clean.type, 'trend'); a.onMove({ x: 122, y: 23 }, {}); a.onUp({ x: 122, y: 23 });
  assert.equal(a.sel.type, 'trend'); assert.deepEqual(a.sel.pts, [{ t: 20000, p: 280 }, { t: 120000, p: 280 }]);
  stroke(); t.mock.timers.tick(450); a.onMove({ x: 140, y: 80 }, {}); a.onUp({ x: 140, y: 80 });
  assert.equal(a.sel.type, 'pencil'); assert.equal(a.sel.pts.length, 4);
  assert.equal(a.items.length, 3); assert.equal(app.tool, 'pencil');
});
