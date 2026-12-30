import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLayout, layoutId, layoutLabel, gridTemplate, layoutIcon } from '../grid.js';

test('the four original layout names keep their meaning', () => {
  assert.deepEqual(['l1', 'l2', 'l2v', 'l4'].map(id => { const g = parseLayout(id); return [g.rows, g.cols, g.n]; }), [[1, 1, 1], [1, 2, 2], [2, 1, 2], [2, 2, 4]]);
  assert.deepEqual([layoutId(1, 1), layoutId(1, 2), layoutId(2, 1), layoutId(2, 2)], ['l1', 'l2', 'l2v', 'l4']);
});
test('painted grids go up to 16 charts and round-trip', () => {
  assert.equal(layoutId(4, 4), 'g4x4'); assert.equal(parseLayout('g4x4').n, 16);
  assert.equal(parseLayout('g2x3').n, 6);
  for (let r = 1; r <= 4; r++) for (let c = 1; c <= 4; c++) assert.deepEqual(parseLayout(layoutId(r, c)), { rows: r, cols: c, n: r * c });
  assert.equal(layoutLabel('g3x2'), '6 charts, 3 × 2');
  assert.equal(gridTemplate('g3x2'), 'repeat(3, minmax(0, 1fr)) / repeat(2, minmax(0, 1fr))');
});
test('an unknown layout name opens as a single chart', () => {
  for (const id of ['g5x5', 'g0x2', 'future', 'constructor', '', null, undefined, 7]) assert.equal(parseLayout(id).n, 1);
});
test('the icon draws one line per division', () => {
  assert.match(layoutIcon('l2'), /d="M10 1v12"/);
  assert.match(layoutIcon('g1x3'), /d="M7 1v12M13 1v12"/);
  assert.doesNotMatch(layoutIcon('l1'), /<path/);
});
