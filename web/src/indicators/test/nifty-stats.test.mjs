import test from 'node:test';
import assert from 'node:assert/strict';
import { INDICATORS } from '../index.js';

test('Nifty statistics use IST sessions, reference ratio and captured-flow labels', () => {
  const bar = (t, buy, sell, coverage = 'estimated') => ({ t: Date.parse(t), o: 22500, h: 22501, l: 22499, c: 22500, v: buy + sell, bv: buy, sv: sell, n: 10, fp: [], flowCoverage: coverage });
  const bars = [bar('2026-10-23T08:00:00+05:30', 65, 13), bar('2026-10-23T09:15:00+05:30', 13, 26), bar('2026-10-23T09:20:00+05:30', 10, 0, 'unavailable'),
    { ...bar('2026-10-23T09:25:00+05:30', 13, 26, 'partial'), v: 100 }];
  const result = INDICATORS.barstats.compute({ bars, inputs: {}, symbol: 'NIFTYV6', tick: .1 });
  assert.deepEqual(result.rows.slice(0, 4).map(r => r.id), ['volume', 'cvd', 'delta_pct', 'delta']);
  const cvd = result.rows.find(r => r.id === 'cvd');
  assert.equal(cvd.values[1], -13); assert.match(cvd.title, /captured/i);
  const ratio = result.rows.find(r => r.id === 'delta_pct');
  assert.equal(ratio.title, 'Delta/Vol'); assert.equal(ratio.format, 'raw');
  assert.ok(Math.abs(ratio.values[1] + 1 / 3) < 1e-9);
  assert.equal(ratio.values[3], -.13);
  assert.ok(Number.isNaN(result.rows.find(r => r.id === 'delta').values[2]));
});
