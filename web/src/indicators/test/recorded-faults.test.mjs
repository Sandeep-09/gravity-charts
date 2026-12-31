// Faults found by comparing the indicators with an independent count of recorded trades.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeBigTrades } from '../trades.js';
import { cvdBySize } from '../parity-flow.js';

test('trades stored without an order ID ("0") are not joined into one order', () => {
  assert.equal(mergeBigTrades([[0, 10, 6, 1, '0'], [1, 11, 5, -1, '0']], { minSize: 10 }).length, 0);
  assert.equal(mergeBigTrades([[0, 10, 6, 1, '7'], [1, 11, 5, 1, '7']], { minSize: 10 }).length, 1);
});

test('CVD by Size asks for trades from the session open, not from the edge of the screen', () => {
  const bars = [{ t: Date.UTC(2026, 11, 30, 18) }, { t: Date.UTC(2026, 11, 30, 19) }];
  assert.equal(cvdBySize.tapeFrom(bars, { anchor: 'Session' }, 'NQH7'), Date.UTC(2026, 11, 29, 23));
  assert.equal(cvdBySize.tapeFrom(bars, { anchor: 'Continuous' }, 'NQH7'), null);
  assert.equal(cvdBySize.tapeFrom([], { anchor: 'Session' }, 'NQH7'), null);
});
