import test from 'node:test';
import assert from 'node:assert/strict';
import { Drawings } from '../drawings/manager.js';
import { rectangleHandles, resizeRectangle } from '../drawings/rectangle.js';
import { defaultItem, registerDrawingExtension, unregisterDrawingExtension, toolDef, TOOL_GROUPS } from '../drawings/types.js';
import { normalizeItem, serialize, deserialize } from '../drawings/store.js';

const memory = new Map();
globalThis.localStorage = {
  getItem: k => memory.get(k) ?? null,
  setItem: (k, v) => memory.set(k, v),
};

function fixture(settings = { root: 'NQ', tf: 300 }) {
  const history = [], events = [];
  const app = { tool: 'cursor', magnet: false, state: {}, tz: 'UTC',
    setTool(t) { this.tool = t; },
    recordDrawing(ch, before, after, root) { history.push({ ch, before, after, root }); },
    emit(...e) { events.push(e); },
  };
  const ch = { app, s: settings, panes: [{ top: 0, h: 200 }], plotW: 500, plotH: 250,
    tick: 0.25, decimals: 2, spacing: 10, bars: [], meta: { pointValue: 20 },
    timeAtX: x => x * 1000, xAtTime: t => t / 1000,
    vAtY: (p, y) => 300 - y, py: p => 300 - p,
    idxAtX: x => x / 10, invalidate() {}, emit(...e) { events.push(e); },
  };
  const manager = new Drawings(ch); ch.drawings = manager; manager.load();
  return { manager, ch, app, history, events };
}

const points = [{ t: 20000, p: 280 }, { t: 120000, p: 180 }];

test('rectangle exposes every corner and edge midpoint in both anchor orders', () => {
  const a = rectangleHandles([[20, 20], [120, 120]]);
  assert.deepEqual(a.map(h => h.id), ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']);
  assert.deepEqual(rectangleHandles([[120, 120], [20, 20]]), a);
  assert.deepEqual(a.find(h => h.id === 'n').xy, [70, 20]);
});

test('rectangle resizing moves only the selected sides and permits crossing', () => {
  assert.deepEqual(resizeRectangle(points, 'w', { t: 140000, p: 50 }), [{ t: 140000, p: 280 }, { t: 120000, p: 180 }]);
  assert.deepEqual(resizeRectangle(points, 'n', { t: 1, p: 150 }), [{ t: 20000, p: 150 }, { t: 120000, p: 180 }]);
  assert.deepEqual(resizeRectangle(points, 'se', { t: 10000, p: 290 }), [{ t: 20000, p: 280 }, { t: 10000, p: 290 }]);
});

test('each rectangle handle starts a resize and records exactly one undo entry', () => {
  for (const handle of rectangleHandles([[20, 20], [120, 120]])) {
    const { manager: m, history } = fixture();
    const item = defaultItem('rect', structuredClone(points)); m.add(item); history.length = 0;
    assert.equal(m.hit({ x: handle.xy[0], y: handle.xy[1] }).handle, handle.id);
    assert.equal(m.onDown({ x: handle.xy[0], y: handle.xy[1] }, {}), true);
    m.onMove({ x: handle.xy[0] + 15, y: handle.xy[1] + 12 }, {});
    m.onUp({ x: handle.xy[0] + 15, y: handle.xy[1] + 12 });
    assert.equal(history.length, 1, handle.id);
    assert.deepEqual(item.pts, resizeRectangle(points, handle.id, { t: (handle.xy[0] + 15) * 1000, p: 300 - handle.xy[1] - 12 }));
    m.applyJSON(history[0].before);
    assert.deepEqual(m.items[0].pts, points);
    m.applyJSON(history[0].after);
    assert.deepEqual(m.items[0].pts, item.pts);
  }
});

test('resizing past opposite edges remains attached to the grabbed corner', () => {
  const { manager: m } = fixture(); m.add(defaultItem('rect', structuredClone(points)));
  m.onDown({ x: 20, y: 20 }, {});
  m.onMove({ x: 150, y: 150 }, {});
  assert.deepEqual(m.sel.pts, [{ t: 150000, p: 150 }, { t: 120000, p: 180 }]);
  m.onMove({ x: 160, y: 160 }, {});
  assert.deepEqual(m.sel.pts, [{ t: 160000, p: 140 }, { t: 120000, p: 180 }]);
});

test('dragging a rectangle interior translates both anchors without changing dimensions', () => {
  const { manager: m, history } = fixture(); m.add(defaultItem('rect', structuredClone(points))); history.length = 0;
  m.onDown({ x: 60, y: 60 }, {}); m.onMove({ x: 80, y: 65 }, {}); m.onUp({ x: 80, y: 65 });
  assert.deepEqual(m.sel.pts, [{ t: 40000, p: 275 }, { t: 140000, p: 175 }]);
  assert.equal(history.length, 1);
});

test('lock prevents resize, movement and Alt cloning', () => {
  const { manager: m, app, history } = fixture(); m.add(defaultItem('rect', structuredClone(points))); history.length = 0;
  app.lockDrawings = true;
  m.onDown({ x: 20, y: 20 }, { altKey: true }); m.onMove({ x: 80, y: 65 }, {}); m.onUp({ x: 80, y: 65 });
  assert.deepEqual(m.sel.pts, points); assert.equal(m.items.length, 1); assert.equal(history.length, 0);
});

test('Alt drag clones and records the clone and translation as one undo action', () => {
  const { manager: m, history } = fixture(); m.add(defaultItem('rect', structuredClone(points))); history.length = 0;
  m.onDown({ x: 60, y: 60 }, { altKey: true }); m.onMove({ x: 80, y: 65 }, {}); m.onUp({ x: 80, y: 65 });
  assert.equal(m.items.length, 2); assert.equal(history.length, 1);
  m.applyJSON(history[0].before); assert.equal(m.items.length, 1);
});

test('Escape during a move or clone restores the starting state', () => {
  const { manager: m, history, ch } = fixture(); m.add(defaultItem('rect', structuredClone(points))); history.length = 0;
  m.onDown({ x: 60, y: 60 }, {}); m.onMove({ x: 80, y: 65 }, {}); m.cancel();
  assert.deepEqual(m.sel.pts, points); assert.equal(history.length, 0);
  m.onDown({ x: 60, y: 60 }, { altKey: true }); m.onMove({ x: 80, y: 65 }, {}); m.cancel();
  assert.equal(m.items.length, 1); assert.equal(history.length, 0);
  assert.equal(ch.s.drawings.length, 1); assert.equal(ch.s.drawingsBySymbol.NQ.length, 1);
  assert.equal(m.sel, m.items[0]);
});

test('drag creation and click-click creation both anchor the rectangle at the released point', () => {
  for (const clickClick of [false, true]) {
    const { manager: m, app, history } = fixture(); app.tool = 'rect';
    m.onDown({ x: 20, y: 20 }, {});
    if (clickClick) { m.onUp({ x: 20, y: 20 }); m.onHover({ x: 120, y: 120 }); m.onDown({ x: 120, y: 120 }, {}); }
    else { m.onMove({ x: 120, y: 120 }, {}); m.onUp({ x: 120, y: 120 }); }
    assert.equal(m.items.length, 1); assert.deepEqual(m.items[0].pts, points);
    assert.equal(history.length, 1); assert.equal(app.tool, 'cursor');
  }
});

test('three-anchor shapes wait for the third click instead of committing a preview twice', () => {
  const { manager: m, app } = fixture(); app.tool = 'triangle';
  m.onDown({ x: 20, y: 20 }, {}); m.onMove({ x: 120, y: 120 }, {}); m.onUp({ x: 120, y: 120 });
  assert.equal(m.items.length, 0); assert.equal(m.creating.committed.length, 2);
  m.onHover({ x: 200, y: 50 }); m.onDown({ x: 200, y: 50 }, {});
  assert.equal(m.items.length, 1); assert.equal(m.items[0].pts.length, 3);
});

test('finishing an incomplete tool keeps it editable and never saves an invisible drawing', () => {
  const { manager: m, app, history } = fixture(); app.tool = 'rect';
  m.onDown({ x: 20, y: 20 }, {}); m.onUp({ x: 20, y: 20 });
  assert.equal(m.finishCreate(), false); assert.ok(m.creating);
  assert.equal(m.items.length, 0); assert.equal(history.length, 0);
  m.onDown({ x: 120, y: 120 }, {});
  assert.equal(m.items.length, 1); assert.deepEqual(m.items[0].pts, points);
});

test('drawings are scoped by chart slot and symbol, including undo of another symbol', () => {
  const { manager: m, ch } = fixture(); m.add(defaultItem('rect', structuredClone(points)));
  const nq = serialize(m.items); ch.s.root = 'GC'; m.load(); assert.equal(m.items.length, 0);
  m.add(defaultItem('hline', [{ t: 1, p: 200 }]));
  m.applyJSON('[]', 'NQ'); assert.equal(m.items.length, 1); assert.equal(ch.s.drawingsBySymbol.NQ.length, 0);
  m.applyJSON(nq, 'NQ'); ch.s.root = 'NQ'; m.load(); assert.equal(m.items[0].type, 'rect');
  const another = fixture({ root: 'NQ', tf: 300 }); assert.equal(another.manager.items.length, 0);
});

test('legacy symbol drawing storage migrates without changing its anchors', () => {
  localStorage.setItem('gravity.drawings.ES', JSON.stringify([{ type: 'rect', pts: points, id: 19 }]));
  const { manager: m, ch } = fixture({ root: 'ES', tf: 300 });
  assert.deepEqual(m.items[0].pts, points); assert.equal(ch.s.drawingsBySymbol.ES[0].id, 19);
});

test('custom rectangle registers in My tools and persists enough metadata to reload offline', () => {
  const manifest = { id: 'expandable_rectangle', kind: 'drawing', name: 'Expandable rectangle', base: 'rect', style: { color: '#ff6600', fillAlpha: 0.2 }, extendLeft: true, extendRight: true };
  const d = registerDrawingExtension(manifest); assert.equal(d.baseId, 'rect');
  assert.equal(TOOL_GROUPS.find(g => g.id === 'custom').tools[0].id, manifest.id);
  const item = defaultItem(d.id, structuredClone(points));
  const saved = serialize([item]); unregisterDrawingExtension(d.id);
  const back = deserialize(saved)[0]; assert.equal(back.baseId, 'rect'); assert.equal(back.readonly, undefined);
  assert.equal(back.extendLeft, true); assert.equal(back.extendRight, true); assert.equal(back.color, '#ff6600');
  const { manager: m } = fixture(); m.add(back);
  const shape = m.buildItem(back)[0]; assert.equal(shape.x, 0); assert.equal(shape.w, 500);
  assert.equal(m.hit({ x: 20, y: 20 }).handle, 'nw');
});

test('extension registration rejects replacement, unknown bases and invalid styles', () => {
  const good = { id: 'new_shape', kind: 'drawing', name: 'Shape', base: 'rect' };
  assert.throws(() => registerDrawingExtension({ ...good, id: 'rect' }), /replace/);
  assert.throws(() => registerDrawingExtension({ ...good, base: 'constructor' }), /Unsupported/);
  assert.throws(() => registerDrawingExtension({ ...good, style: { width: Infinity } }), /width/);
  assert.throws(() => registerDrawingExtension({ ...good, style: { color: 'url(javascript:x)' } }), /colour/);
  assert.equal(toolDef('__proto__'), null);
  assert.equal(normalizeItem({ type: 'not_here', pts: points }).readonly, true);
});

test('drawings cannot start in an indicator pane', () => {
  const { manager: m, app } = fixture(); app.tool = 'rect';
  assert.equal(m.onDown({ x: 30, y: 220 }, {}), false);
});

test('Bar Pattern captures recorded OHLC once and retains it when moved and reloaded', () => {
  const { manager: m, app, ch } = fixture();
  ch.bars = [{ t: 30000, o: 20, h: 25, l: 18, c: 23 }, { t: 70000, o: 23, h: 27, l: 21, c: 26 }];
  app.tool = 'barPattern'; m.onDown({ x: 20, y: 20 }, {}); m.onMove({ x: 120, y: 120 }, {}); m.onUp({ x: 120, y: 120 });
  const item = m.items[0]; assert.equal(item.pattern.length, 2); assert.equal(item.pattern[0].o, 20);
  const before = m.buildItem(item); assert.equal(before.filter(s => s.k === 'rect').length, 2);
  ch.bars[0].c = 999;
  item.pts = [{ t: 150000, p: 290 }, { t: 250000, p: 190 }];
  m.applyJSON(serialize(m.items));
  assert.equal(m.items[0].pattern[0].c, 23);
  assert.equal(m.buildItem(m.items[0]).filter(s => s.k === 'rect').length, 2);
});

test('Ghost Feed represents only the user-drawn path and labels it a manual projection', () => {
  const def = toolDef('ghostFeed');
  assert.equal(def.anchors, 'n');
  const shapes = def.build([[10, 100], [30, 70], [50, 80]], { upColor: 'green', downColor: 'red' });
  const bodies = shapes.filter(s => s.k === 'rect'); assert.equal(bodies.length, 2);
  assert.equal(bodies[0].h, 30); assert.equal(bodies[1].h, 10);
  assert.ok(shapes.some(s => s.text === 'Manual projection'));
});

test('Regression Trend fits recorded closes and transforms prices only when rendering', () => {
  const def = toolDef('regression');
  const shapes = def.build([[0, 0], [20, 50]], { bars: [{ t: 0, c: 10 }, { t: 1, c: 20 }, { t: 2, c: 30 }], xAtTime: t => t * 10, yAtPrice: p => Math.log(p) });
  assert.equal(shapes[0].pts[0][1], Math.log(10));
  assert.equal(shapes[0].pts[1][1], Math.log(30));
  assert.equal(def.anchors, 2);
});
