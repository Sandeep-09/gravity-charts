import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPanel, panelEntry, isPanel, groupedEntries, arrange, movePanel, canMove, resizePair } from '../panel-registry.js';

test('register, list by group, search, remove', () => {
  const off = [registerPanel({ id: 'x-tool', title: 'Heat', group: 'Tools', run() {} }), registerPanel({ id: 'x-flow', title: 'Flow', group: 'Order flow', keywords: 'delta', create() {} }), registerPanel({ id: 'x-new', title: 'Extra', group: 'Brand new', create() {} })];
  assert.deepEqual(groupedEntries().map(g => [g.name, g.items.map(e => e.id)]), [['Order flow', ['x-flow']], ['Tools', ['x-tool']], ['Brand new', ['x-new']]]);
  assert.deepEqual(groupedEntries('delta').map(g => g.items[0].id), ['x-flow']);
  assert.deepEqual([isPanel('x-flow'), isPanel('x-tool'), isPanel('nope')], [true, false, false]);
  off.forEach(f => f()); assert.equal(panelEntry('x-flow'), null);
  assert.throws(() => registerPanel({ id: 'a', title: 'A' }), /needs create/); assert.throws(() => registerPanel({ title: 'A' }), /id and a title/);
});
test('an old layout is one column in its saved order', () => {
  assert.deepEqual(arrange(['watchlist', 'book', 'tape'], undefined), { cols: [['watchlist', 'book', 'tape']], widths: [1], heights: { watchlist: 1, book: 1, tape: 1 } });
  assert.deepEqual(arrange([], undefined).cols, []);
});
test('closed and unknown panels leave their place; new ones join the last column', () => {
  const saved = { cols: [['book', 'gone'], ['gone2'], ['tape', 'book']], widths: [2, 1, 3], heights: { book: 1.5, tape: 'x' } };
  assert.deepEqual(arrange(['book', 'tape', 'alerts'], saved), { cols: [['book'], ['tape', 'alerts']], widths: [2, 3], heights: { book: 1.5, tape: 1, alerts: 1 } });
  assert.deepEqual(arrange(['book'], { cols: 'bad', heights: null }).cols, [['book']]);
});
test('moving panels makes, fills and removes columns', () => {
  const one = arrange(['a', 'b'], null), two = movePanel(one, 'b', 'right');
  assert.deepEqual(two.cols, [['a'], ['b']]); assert.deepEqual(two.widths, [1, 1]);
  assert.deepEqual(movePanel(two, 'b', 'left').cols, [['a', 'b']]);
  assert.deepEqual(movePanel(one, 'a', 'left').cols, [['a'], ['b']]);
  assert.deepEqual(movePanel(one, 'a', 'down').cols, [['b', 'a']]);
  assert.deepEqual([canMove(one, 'a', 'up'), canMove(two, 'b', 'right'), canMove(two, 'a', 'right'), canMove(one, 'zz', 'up')], [false, false, true, false]);
});
test('dragging a line between neighbours keeps their total and the minimum', () => {
  assert.deepEqual(resizePair(300, 100, 1.5, 0.5, -100, 80), [1, 1]);
  assert.deepEqual(resizePair(200, 200, 1, 1, 500, 100), [1.5, 0.5]);
  assert.deepEqual(resizePair(50, 50, 1, 1, 30, 80), [1, 1]);
});
