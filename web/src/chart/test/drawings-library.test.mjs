// Shared drawings, copies between symbols, order, position reversal, folders, sets, tool search and
// stroke clean-up. Expected numbers are worked by hand.
import test from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => { mem.set(k, String(v)); } };

const S = await import('../drawings/store.js');
const { scopeOf, siblingSlots, missingShared, syncShared } = await import('../drawings/scope.js');
const X = await import('../drawings/transfer.js');
const { cleanStroke } = await import('../drawings/stroke.js');
const { searchTools } = await import('../drawings/tool-search.js');
const { squarePoint } = await import('../drawings/geometry.js');
const { TOOL_LIST } = await import('../drawings/types.js');

// Written by the build before these fields existed (commit daef080).
const OLD_SAVE = '[{"id":11,"type":"trend","pts":[{"t":1000,"p":100.25},{"t":2000,"p":101}],"color":"#ff0000","width":3,"style":"solid","fill":null,"fillAlpha":0.12,"text":"","textSize":12,"textColor":null,"align":"left","locked":false,"hidden":false,"name":"Trend Line","tfs":null,"src":"","icon":"","note":"","extendLeft":false,"extendRight":false},{"id":12,"type":"rect","pts":[{"t":1000,"p":5},{"t":2000,"p":9}],"color":null,"width":1.5,"style":"solid","fill":"#00ff00","fillAlpha":0.3,"text":"","textSize":12,"textColor":null,"align":"left","locked":true,"hidden":false,"name":"Zone","tfs":[60,300],"src":"","icon":"","note":"","extendLeft":false,"extendRight":true},{"id":13,"type":"longPosition","pts":[{"t":1,"p":100},{"t":2,"p":110},{"t":2,"p":95}],"color":null,"width":1.5,"style":"solid","fill":null,"fillAlpha":0.12,"text":"","textSize":12,"textColor":null,"align":"left","locked":false,"hidden":false,"name":"Long Position","tfs":null,"qty":2,"src":"","icon":"","note":"plan","extendLeft":false,"extendRight":false},{"id":14,"type":"text","pts":[{"t":5,"p":6}],"color":null,"width":1.5,"style":"solid","fill":null,"fillAlpha":0.12,"text":"hi","textSize":12,"textColor":null,"align":"left","locked":false,"hidden":true,"name":"Text","tfs":null,"src":"","icon":"","note":"","extendLeft":false,"extendRight":false},{"id":15,"type":"gone","pts":[{"t":1,"p":2}],"color":null,"width":1.5,"style":"solid","fill":null,"fillAlpha":0.12,"text":"","textSize":12,"textColor":null,"align":"left","locked":false,"hidden":false,"name":"Old","tfs":null,"src":"","icon":"","note":"","extendLeft":false,"extendRight":false,"readonly":true}]';

test('drawings saved by the previous build load and save byte for byte', () => {
  assert.equal(S.serialize(S.deserialize(OLD_SAVE)), OLD_SAVE);
});

test('new fields are optional, survive a reload and are dropped when invalid', () => {
  const base = JSON.parse(OLD_SAVE)[0];
  const back = S.deserialize(S.serialize([S.normalizeItem({ ...base, scope: 'all', folder: ' Plan ', stats: true })]))[0];
  assert.equal(back.scope, 'all'); assert.equal(back.folder, 'Plan'); assert.equal(back.stats, true);
  const { scope, folder, stats, ...rest } = back;
  assert.deepEqual(JSON.parse(JSON.stringify(rest)), base); // an older build sees a normal drawing plus fields it ignores
  const bad = S.normalizeItem({ ...base, scope: 'chart', folder: '  ', stats: 'yes' });
  assert.equal(S.serialize([bad]), S.serialize([base]));
});

const line = (id, extra = {}) => S.normalizeItem({ id, type: 'trend', pts: [{ t: 1, p: 10 }, { t: 2, p: 20 }], ...extra });
const chart = (root, list) => ({ root, drawings: list, drawingsBySymbol: { [root]: list } });
function book() {
  const a = chart('NQ', []), b = chart('NQ', []), other = chart('GC', []), c = chart('NQ', []);
  return { a, b, other, c, state: { workspaces: [{ charts: [a, b, other] }, { charts: [c] }] } };
}
const ids = c => c.drawingsBySymbol.NQ.map(d => d.id);

test('scope decides which charts receive a drawing', () => {
  const { a, b, other, c, state } = book();
  assert.deepEqual(siblingSlots(state, a).map(s => s.sameLayout), [true, true, false]);
  assert.equal(syncShared(state, a, 'NQ', [], [line(1)]).length, 0);
  syncShared(state, a, 'NQ', [], [line(2, { scope: 'layout' })]);
  assert.deepEqual([ids(b), ids(c)], [[2], []]);
  syncShared(state, a, 'NQ', [], [line(3, { scope: 'all' })]);
  assert.deepEqual([ids(b), ids(c)], [[2, 3], [3]]);
  assert.equal(other.drawingsBySymbol.NQ, undefined); assert.equal(b.drawings, b.drawingsBySymbol.NQ);
});

test('edits, narrower scope and deletion follow the drawing', () => {
  const { a, b, c, state } = book();
  const all = line(1, { scope: 'all' }); syncShared(state, a, 'NQ', [], [all]);
  const red = { ...all, color: '#ff0000' }; syncShared(state, a, 'NQ', [all], [red]);
  assert.equal(c.drawings[0].color, '#ff0000'); assert.notEqual(c.drawings[0], red);
  const layout = { ...red, scope: 'layout' }; syncShared(state, a, 'NQ', [red], [layout]);
  assert.deepEqual([ids(b), ids(c)], [[1], []]); assert.equal(scopeOf(b.drawings[0]), 'layout');
  syncShared(state, a, 'NQ', [layout], []); assert.deepEqual(ids(b), []);
});

test('a chart keeps its own drawing when a shared one has the same id', () => {
  const { a, b, state } = book(); b.drawings.push(line(1, { color: '#00ff00' }));
  const shared = line(1, { scope: 'all' });
  syncShared(state, a, 'NQ', [], [shared]); syncShared(state, a, 'NQ', [shared], []);
  assert.deepEqual(ids(b), [1]); assert.equal(b.drawings[0].color, '#00ff00');
});

test('a chart that opens a symbol later collects shared drawings once', () => {
  const { a, other, c, state } = book();
  a.drawingsBySymbol.NQ.push(line(1), line(2, { scope: 'layout' }), line(3, { scope: 'all' }));
  assert.deepEqual(missingShared(state, other, 'NQ', []).map(d => d.id), [2, 3]);
  assert.deepEqual(missingShared(state, c, 'NQ', []).map(d => d.id), [3]);
  assert.deepEqual(missingShared(state, c, 'NQ', [line(3)]), []);
});

test('a chart never opened since the old format keeps its drawings when a shared one arrives', () => {
  const { a, c, state } = book(); delete c.drawingsBySymbol; c.drawings = [line(9)];
  syncShared(state, a, 'NQ', [], [line(1, { scope: 'all' })]);
  assert.deepEqual(ids(c), [9, 1]);
});

test('a copy keeps prices on the same symbol and percentage distance on another', () => {
  const src = line(5, { scope: 'all', folder: 'F', pts: [{ t: 1, p: 200 }, { t: 2, p: 210 }] });
  const pack = X.packItems([src], { symbol: 'NQ', ref: 200 });
  const [same] = X.unpackItems(pack, { symbol: 'NQ', ref: 50, tick: 0.25 });
  assert.deepEqual(same.pts, src.pts); assert.notEqual(same.id, 5); assert.equal(same.scope, undefined); assert.equal(same.folder, 'F');
  // 210 is 5% above 200; 5% above 51 is 53.55, which rounds to 53.5 on a 0.25 tick
  const [other] = X.unpackItems(pack, { symbol: 'GC', ref: 51, tick: 0.25 });
  assert.deepEqual(other.pts, [{ t: 1, p: 51 }, { t: 2, p: 53.5 }]);
  assert.deepEqual(X.unpackItems({ ...pack, ref: null }, { symbol: 'GC', ref: 51 })[0].pts, src.pts);
  assert.equal(src.scope, 'all');
});

test('order changes move one drawing and stop at the ends', () => {
  const [a, b, c] = [1, 2, 3].map(id => line(id)), l = [a, b, c];
  const order = (item, where) => X.reorder(l, item, where).map(d => d.id).join('');
  assert.equal(order(a, 'front'), '231'); assert.equal(order(c, 'back'), '312');
  assert.equal(order(a, 'forward'), '213'); assert.equal(order(c, 'backward'), '132');
  assert.equal(X.reorder(l, c, 'front'), l); assert.equal(X.reorder(l, a, 'backward'), l);
});

test('reversing a position mirrors target and stop around the entry', () => {
  const item = S.deserialize(OLD_SAVE)[2]; // long 100, target 110, stop 95
  assert.equal(X.reversePosition(item, 0.25), true);
  assert.equal(item.type, 'shortPosition'); assert.equal(item.name, 'Short Position');
  assert.deepEqual(item.pts, [{ t: 1, p: 100 }, { t: 2, p: 90 }, { t: 2, p: 105 }]);
  item.name = 'My plan'; X.reversePosition(item, 0.25);
  assert.equal(item.type, 'longPosition'); assert.equal(item.name, 'My plan');
  assert.deepEqual(item.pts.map(p => p.p), [100, 110, 95]);
  assert.equal(X.reversePosition(line(1), 0.25), false);
});

test('folders group in name order with loose drawings last', () => {
  const g = X.groupByFolder([line(1), line(2, { folder: 'B' }), line(3, { folder: 'A' }), line(4, { folder: 'B' })]);
  assert.deepEqual(g.map(x => [x.name, x.items.map(d => d.id)]), [['A', [3]], ['B', [2, 4]], ['', [1]]]);
});

test('named sets save, replace by name and symbol, and delete', () => {
  assert.equal(X.saveSet(' ', X.packItems([], {})), false);
  X.saveSet('Open', X.packItems([line(1)], { symbol: 'NQ', ref: 10 }));
  X.saveSet('Open', X.packItems([line(1), line(2)], { symbol: 'NQ', ref: 10 }));
  X.saveSet('Open', X.packItems([line(1)], { symbol: 'GC', ref: 10 }));
  assert.deepEqual(X.loadSets().map(s => [s.symbol, s.items.length]), [['NQ', 2], ['GC', 1]]);
  X.deleteSet(X.loadSets()[0].id); assert.deepEqual(X.loadSets().map(s => s.symbol), ['GC']);
});

test('tools are found by any word, initials or part of a word, best match first', () => {
  const find = q => searchTools(TOOL_LIST, q).map(t => t.id);
  assert.equal(find('trend line')[0], 'trend'); assert.equal(find('rect')[0], 'rect');
  assert.ok(find('retr fib').includes('fibRetracement')); assert.ok(find('fr').includes('fibRetracement'));
  assert.deepEqual(find('zzz'), []); assert.equal(find(' ').length, TOOL_LIST.length);
});

test('a square takes the longer side and keeps the drag direction', () => {
  assert.deepEqual(squarePoint([10, 10], [40, 20]), [40, 40]);
  assert.deepEqual(squarePoint([10, 10], [5, -20]), [-20, -20]);
});

test('a shaky straight stroke becomes a line, flat when nearly flat', () => {
  assert.deepEqual(cleanStroke([[0, 0], [50, 4], [100, 100 * 0.04]]), { type: 'trend', pts: [[0, 0], [100, 0]] }); // 2.3 degrees
  assert.deepEqual(cleanStroke([[0, 0], [52, 48], [100, 100]]), { type: 'trend', pts: [[0, 0], [100, 100]] });
  assert.deepEqual(cleanStroke([[0, 0], [2, 100]]), { type: 'trend', pts: [[0, 0], [0, 100]] });
});

test('a closed four-corner stroke becomes a box; other shapes stay freehand', () => {
  assert.deepEqual(cleanStroke([[10, 12], [110, 10], [108, 60], [12, 58], [11, 15]]), { type: 'rect', pts: [[10, 10], [110, 60]] });
  const circle = Array.from({ length: 33 }, (_, i) => [50 + 50 * Math.cos(i * Math.PI / 16), 50 + 50 * Math.sin(i * Math.PI / 16)]);
  assert.equal(cleanStroke(circle), null);
  assert.equal(cleanStroke([[0, 0], [100, 0], [50, 80], [0, 0]]), null); // triangle
  assert.equal(cleanStroke([[0, 0], [50, 60], [100, 0]]), null);         // V
  assert.equal(cleanStroke([[0, 0], [5, 5]]), null);                      // a dot
});
