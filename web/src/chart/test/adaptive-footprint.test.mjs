import test from 'node:test';
import assert from 'node:assert/strict';

const { adaptiveFootprint, hasFootprintRows } = await import('../adaptive-footprint.js');

test('automatic zoom uses separate entry and exit thresholds', () => {
  assert.equal(typeof adaptiveFootprint, 'function');
  const select = (spacing, rowPx, previous = 'candles') =>
    adaptiveFootprint({ spacing, geometry: { rowPx }, previous });
  assert.equal(select(71, 12), 'candles');
  assert.equal(select(72, 10), 'footprint');
  assert.equal(select(66, 9, 'footprint'), 'footprint');
  assert.equal(select(66, 9), 'candles');
  assert.equal(select(60, 8, 'footprint'), 'footprint');
  assert.equal(select(59, 12, 'footprint'), 'candles');
  assert.equal(select(100, 7, 'footprint'), 'candles');
  assert.equal(select(100, 9), 'candles');
});

test('unreadable or invalid geometry stays in candles', () => {
  for (const geometry of [null, undefined, { rowPx: NaN }, { rowPx: Infinity }, { rowPx: 0 }]) {
    assert.equal(adaptiveFootprint({ spacing: 100, geometry, previous: 'footprint' }), 'candles');
  }
  assert.equal(adaptiveFootprint({ spacing: NaN, geometry: { rowPx: 20 } }), 'candles');
});

test('recorded zero-volume rows are distinct from missing or unavailable flow', () => {
  assert.equal(hasFootprintRows({ fp: [[100, 0, 0]] }), true);
  assert.equal(hasFootprintRows({ fpm: new Map([[100, [0, 0]]]) }), true);
  assert.equal(hasFootprintRows({ fp: [] }), false);
  assert.equal(hasFootprintRows({ fp: [[100, 1, 1]], flowCoverage: 'unavailable' }), false);
  assert.equal(hasFootprintRows({ fp: [[100, 1, 1]], fpm: new Map() }), false);
  assert.equal(hasFootprintRows(null), false);
});
