import test from 'node:test';
import assert from 'node:assert/strict';
import { cases } from './market-profile-cases.js';
import { buildNiftyMarketProfile, niftyMpValueArea } from '../nifty-market-profile.js';
for (const [name,run] of Object.entries(cases)) test(name,()=>run(assert.deepEqual));

test('Nifty MP VAL uses preceding row edge when VA reaches the lowest row', () => {
  const rows = [{ price: 100, count: 3 }, { price: 105, count: 1 }, { price: 110, count: 1 }];
  // total = 5, 70% target = ceil(3.5) = 4 -> POC 100 (3) + row 105 (1) -> lo = 0, hi = 1 -> VAL = 95.
  assert.deepEqual(niftyMpValueArea(rows, 70, 5), { poc: 100, vah: 105, val: 95, total: 5 });
  assert.deepEqual(niftyMpValueArea([{ price: 100, count: 2 }], 70, 5), { poc: 100, vah: 100, val: 95, total: 2 });
  // Without explicit step (legacy 2-arg call), fallback stays at rows[0].price.
  assert.deepEqual(niftyMpValueArea(rows, 70), { poc: 100, vah: 105, val: 100, total: 5 });

  const start = Date.parse('2026-10-21T09:15:00+05:30');
  const bar = (m, price) => ({ t: start + m * 60000, o: price, h: price, l: price, c: price });
  const [p] = buildNiftyMarketProfile([bar(0, 100), bar(15, 100), bar(30, 100), bar(45, 105), bar(60, 110)], { tick: 1, rowTicks: 5 });
  assert.deepEqual([p.poc, p.val, p.vah], [100, 95, 105]);
  assert.ok(p.poc > p.val && p.poc <= p.vah, 'POC must fall inside (val, vah]');
});
