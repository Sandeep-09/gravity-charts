import test from 'node:test';
import assert from 'node:assert/strict';
import { rowGroup, formatFootprintVolume, groupPriceRows } from '../footprint-grid.js';

test('fixed 25-tick rows remain ₹2.50 wide at every zoom level', () => {
  for (const pixels of [.1, .5, 1, 5, 30]) assert.equal(rowGroup(pixels, 25), 25);
  assert.equal(rowGroup(3, 0), 4); // existing automatic grouping for other instruments
  const rows = groupPriceRows([[225900, 6.5, 0], [225924, 0, 13], [225925, 19.5, 6.5]], 25);
  assert.deepEqual(rows, [[225900, 6.5, 13], [225925, 19.5, 6.5]]);
  assert.equal(rows.reduce((sum, r) => sum + r[1] + r[2], 0), 45.5);
});

test('formatted quantities retain half units and reference footer precision', () => {
  assert.equal(formatFootprintVolume(6.5), '6.5');
  assert.equal(formatFootprintVolume(19.5), '20');
  assert.equal(formatFootprintVolume(7891, true), '7.89K');
  assert.equal(formatFootprintVolume(5349.5, true), '5.35K');
  assert.equal(formatFootprintVolume(-448.5, true), '-448.5');
  assert.equal(formatFootprintVolume(4310), '4.3K');
});
