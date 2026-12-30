import test from 'node:test';
import assert from 'node:assert/strict';
import { INDICATORS } from '../../../indicators/index.js';
import { evaluateIndicatorAt, listAlertableIndicators, indicatorAlertSummary } from '../indicator-eval.js';

function mkBars(closes, stepMs = 60000) {
  return closes.map((c, i) => ({
    t: 1_700_000_000_000 + i * stepMs,
    o: c, h: c + 1, l: c - 1, c, v: 100, bv: 60, sv: 40, n: 10,
  }));
}

test('SMA(3) vs constant matches hand-worked averages exactly', () => {
  // Closes: [10, 20, 30, 40, 50]
  // SMA(3): [NaN, NaN, 20, 30, 40]
  const bars = mkBars([10, 20, 30, 40, 50]);
  const alert = {
    kind: 'indicator', root: 'NQ', tf: 60, op: 'above',
    lhs: { source: 'indicator', indId: 'sma', plotId: 'sma', inputs: { period: 3 } },
    rhs: { source: 'value', value: 25 },
  };
  assert.equal(evaluateIndicatorAt(alert, bars, 0, {}, INDICATORS), null, 'warmup bar 0 is NaN');
  assert.equal(evaluateIndicatorAt(alert, bars, 1, {}, INDICATORS), null, 'warmup bar 1 is NaN');

  const r2 = evaluateIndicatorAt(alert, bars, 2, {}, INDICATORS);
  assert.equal(r2.lhs, 20); assert.equal(r2.rhs, 25); assert.equal(r2.diff, -5);

  const r3 = evaluateIndicatorAt(alert, bars, 3, {}, INDICATORS);
  assert.equal(r3.lhs, 30); assert.equal(r3.rhs, 25); assert.equal(r3.diff, 5);
});

test('Price vs SMA(3) and Plot vs Plot (SMA(2) vs SMA(4)) match hand-worked values', () => {
  // Closes: [10, 10, 10, 10, 18]
  // Bar 3: SMA(2)=10, SMA(4)=10 -> diff=0
  // Bar 4: SMA(2)=(10+18)/2=14, SMA(4)=(10+10+10+18)/4=12 -> diff=+2
  const bars = mkBars([10, 10, 10, 10, 18]);

  const priceVsSma = {
    lhs: { source: 'price' },
    rhs: { source: 'indicator', indId: 'sma', plotId: 'sma', inputs: { period: 3 } },
  };
  // Bar 4: close=18, SMA(3)=(10+10+18)/3 = 38/3 = 12.6666666667
  const p4 = evaluateIndicatorAt(priceVsSma, bars, 4, {}, INDICATORS);
  assert.equal(p4.lhs, 18);
  assert.ok(Math.abs(p4.rhs - 38 / 3) < 1e-9);
  assert.ok(Math.abs(p4.diff - (18 - 38 / 3)) < 1e-9);

  const cross = {
    lhs: { source: 'indicator', indId: 'sma', plotId: 'sma', inputs: { period: 2 } },
    rhs: { source: 'indicator', indId: 'sma', plotId: 'sma', inputs: { period: 4 } },
  };
  const c3 = evaluateIndicatorAt(cross, bars, 3, {}, INDICATORS);
  assert.equal(c3.lhs, 10); assert.equal(c3.rhs, 10); assert.equal(c3.diff, 0);
  const c4 = evaluateIndicatorAt(cross, bars, 4, {}, INDICATORS);
  assert.equal(c4.lhs, 14); assert.equal(c4.rhs, 12); assert.equal(c4.diff, 2);
});

test('Wilder RSI(3) matches hand-worked value on known gains and losses', () => {
  // Closes: [100, 102, 104, 106, 105]
  // Deltas: [+2, +2, +2, -1]
  // First 3 deltas (bars 1..3): avgGain = 2, avgLoss = 0 => RSI(3) at bar 3 = 100
  // Bar 4 (delta = -1): avgGain = (2*2 + 0)/3 = 4/3, avgLoss = (0*2 + 1)/3 = 1/3
  // RS = (4/3)/(1/3) = 4 => RSI = 100 - 100/(1 + 4) = 80
  const bars = mkBars([100, 102, 104, 106, 105]);
  const alert = {
    lhs: { source: 'indicator', indId: 'rsi', plotId: 'rsi', inputs: { period: 3 } },
    rhs: { source: 'value', value: 70 },
  };
  const r3 = evaluateIndicatorAt(alert, bars, 3, {}, INDICATORS);
  assert.equal(r3.lhs, 100);
  const r4 = evaluateIndicatorAt(alert, bars, 4, {}, INDICATORS);
  assert.ok(Math.abs(r4.lhs - 80) < 1e-9, `expected 80, got ${r4.lhs}`);
  assert.ok(Math.abs(r4.diff - 10) < 1e-9);
});

test('strictCausal closed-bar evaluation is completely unaffected by forming-bar mutations', () => {
  const alert = {
    lhs: { source: 'indicator', indId: 'ema', plotId: 'ema', inputs: { period: 3 } },
    rhs: { source: 'value', value: 105 },
  };
  const barsA = mkBars([100, 102, 104, 106, 500]);   // forming bar at index 4 = 500
  const barsB = mkBars([100, 102, 104, 106, 1]);     // forming bar at index 4 = 1

  const evalA = evaluateIndicatorAt(alert, barsA, 3, {}, INDICATORS, null, { strictCausal: true });
  const evalB = evaluateIndicatorAt(alert, barsB, 3, {}, INDICATORS, null, { strictCausal: true });
  assert.deepEqual(evalA, evalB);
});

test('handles empty, one-bar and index-symbol volume restrictions cleanly', () => {
  const alert = {
    lhs: { source: 'indicator', indId: 'sma', plotId: 'sma', inputs: { period: 5 } },
    rhs: { source: 'value', value: 100 },
  };
  assert.equal(evaluateIndicatorAt(alert, [], 0, {}, INDICATORS), null);
  assert.equal(evaluateIndicatorAt(alert, mkBars([100]), 0, {}, INDICATORS), null);

  const idxList = listAlertableIndicators(INDICATORS, { kind: 'INDEX', volumeAvailable: false });
  const vwap = idxList.find(x => x.id === 'vwap');
  const rsi = idxList.find(x => x.id === 'rsi');
  assert.equal(vwap.disabled, true);
  assert.match(vwap.reason, /no volume/i);
  assert.equal(rsi.disabled, false);

  const summary = indicatorAlertSummary({
    lhs: { source: 'indicator', indId: 'rsi', plotId: 'rsi', inputs: { period: 14 } },
    rhs: { source: 'value', value: 70 },
  }, 'Crosses above', INDICATORS);
  assert.equal(summary, 'RSI(14) crosses above 70');
});
