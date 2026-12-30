import test from 'node:test';
import assert from 'node:assert/strict';
import { paneKeys, arrangePanes, movePane, dropSpot } from '../types/panes.js';
import { alignCloses, comparePrices, compareChange, CompareSet } from '../types/compare.js';
import { volumeWidth, baselinePrice } from '../types/series.js';
import { rebuiltOptions } from '../types/rebuilt.js';
import { tpoRowTicks } from '../types/tpo.js';
import { EXTRA_TYPES, EXTRA_TYPE_ICONS, drawType } from '../types/index.js';

test('panes keep their order until one is moved', () => {
  assert.deepEqual(paneKeys([{ id: 'rsi' }, { id: 'macd' }, { id: 'rsi' }]), ['rsi#0', 'macd#0', 'rsi#1']);
  assert.deepEqual(arrangePanes(['cvd', 'rsi#0'], undefined), [['cvd'], ['rsi#0']]);
  assert.deepEqual(arrangePanes(['cvd', 'rsi#0', 'macd#0'], [['rsi#0', 'gone#0'], ['cvd']]), [['rsi#0'], ['cvd'], ['macd#0']]);
});
test('a pane moves before, after, into and out of another', () => {
  const g = [['a'], ['b'], ['c']];
  assert.deepEqual(movePane(g, 'c', 'a', 'before'), [['c'], ['a'], ['b']]);
  assert.deepEqual(movePane(g, 'a', 'b', 'after'), [['b'], ['a'], ['c']]);
  assert.deepEqual(movePane(g, 'a', 'c', 'merge'), [['b'], ['c', 'a']]);
  assert.deepEqual(movePane([['a', 'b'], ['c']], 'b', 'a', 'after'), [['a'], ['b'], ['c']]);
  assert.deepEqual(movePane([['a', 'b'], ['c']], 'a', 'b', 'merge'), [['a', 'b'], ['c']]);
  assert.deepEqual(movePane(g, 'c', null, 'after'), [['c'], ['a'], ['b']]);
});
test('the drop place follows the height inside a pane', () => {
  const panes = [{ kind: 'main', top: 0, h: 300 }, { kind: 'ind', top: 300, h: 100 }];
  assert.deepEqual([10, 310, 350, 390].map(y => dropSpot(panes, y).where), ['after', 'before', 'merge', 'after']);
  assert.equal(dropSpot(panes, 500), null);
});

test('a compared symbol starts at the main price and carries its last close over gaps', () => {
  const at = (...ts) => ts.map(t => ({ t })), other = [{ t: 2, c: 50 }, { t: 3, c: 55 }, { t: 6, c: 40 }];
  assert.deepEqual(alignCloses(at(1, 2, 3, 4, 6), other, 0, 4), [null, 50, 55, 55, 40]);
  assert.deepEqual(alignCloses(at(1, 2, 3, 4, 6), other, 3, 4), [55, 40]);
  assert.deepEqual(comparePrices([null, 50, 55, 40], 200), [null, 200, 220, 160]);
  assert.equal(compareChange([null, 50, 55, 40]), -20);
  assert.equal(compareChange([null, null]), null);
});
test('compared symbols subscribe once each and are released with the chart', () => {
  const log = [], series = root => ({ bars: [], ready: true, on: () => () => log.push('off'), release: () => log.push('release ' + root) });
  const hub = { subscribe: r => log.push('sub ' + r), unsubscribe: r => log.push('unsub ' + r), getSeries: r => series(r) };
  const ch = { s: { root: 'NQ', tf: 60, compare: [{ root: 'GC' }, { root: 'NQ' }] }, bars: [], invalidate() {} };
  const set = new CompareSet(ch, hub);
  set.sync(); assert.deepEqual(log, ['sub GC']); // the chart's own symbol is skipped
  set.sync(false); assert.deepEqual(log, ['sub GC', 'off', 'off', 'off', 'release GC', 'unsub GC']);
});

test('volume candles scale with volume and fall back to full width without it', () => {
  assert.equal(volumeWidth(50, 200, 20, 1), 5);
  assert.equal(volumeWidth(1, 200, 20, 1), 1);
  assert.equal(volumeWidth(0, 0, 20, 1), 20);
  assert.equal(baselinePrice(undefined, 7), 7); assert.equal(baselinePrice(5, 7), 5);
});
test('automatic box and reversal sizes come from the average range', () => {
  const bars = Array.from({ length: 20 }, () => ({ o: 10, h: 13, l: 10, c: 10 })); // range 3: a reversal of 5, boxes of half that, 2
  assert.deepEqual(rebuiltOptions('pnf', null, bars, 20, 0.25), { box: 2, reversal: 3, method: 'close' });
  assert.deepEqual(rebuiltOptions('kagi', null, bars, 20, 0.25), { reversal: 5 });
  assert.deepEqual(rebuiltOptions('pnf', { box: 2, boxes: 1, pnfMethod: 'hl' }, bars, 20, 0.25), { box: 2, reversal: 1, method: 'hl' });
  assert.equal(tpoRowTicks(300, 0.25), 40); // 300 / 40 = 7.5 → 10 points
});
test('every new type has an icon and a renderer, and older types are left alone', () => {
  for (const t of EXTRA_TYPES.filter(t => t.id)) { assert.ok(EXTRA_TYPE_ICONS[t.id], t.id); assert.equal(drawType(null, null, null, 1, 0, t.id), true); }
  for (const id of ['candles', 'line', 'footprint', 'heatmap', 'toString']) assert.equal(drawType(null, null, null, 1, 0, id), false);
});
