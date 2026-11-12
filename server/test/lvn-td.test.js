import test from 'node:test';
import assert from 'node:assert/strict';
import { detect, binFor, TodayLvn } from '../src/lvn-td.js';

// Two volume humps (around tick 100 and tick 300) with a thin valley around tick 200.
function twoHumps(scale = 1) {
  const m = new Map();
  for (let pt = 0; pt <= 400; pt++) {
    const v = 1000 * Math.exp(-((pt - 100) ** 2) / 1800) + 900 * Math.exp(-((pt - 300) ** 2) / 1800) + 5;
    m.set(pt, v * scale);
  }
  return m;
}

test('detect finds the valley between two humps, in tick space', () => {
  const zones = detect(twoHumps(), 4, 60);
  assert.equal(zones.length, 1);
  const z = zones[0];
  assert.ok(z.loPt < 200 && z.hiPt > 200, JSON.stringify(z));
  assert.ok(z.hiPt - z.loPt + 1 <= 60, 'capped at max width');
  assert.equal((z.loPt % 4), 0, 'zones start on a row boundary');
});

test('detect ignores a single-hump profile and tiny profiles', () => {
  const one = new Map(); for (let pt = 0; pt <= 200; pt++) one.set(pt, 1000 * Math.exp(-((pt - 100) ** 2) / 1800));
  assert.deepEqual(detect(one, 4, 60), []);
  assert.deepEqual(detect(new Map([[1, 5], [2, 6]]), 4, 60), []);
});

test('binFor = average range / 250, ignoring empty sessions', () => {
  assert.equal(binFor([2400, 2600, 0]), 10);
  assert.equal(binFor([]), 1);
});

function fakeSource(prices, profile) {
  // one trade per minute; the whole profile arrives with the first scan
  let fed = false;
  return {
    firstTradeAtOrAfter: (ts) => { const i = Math.ceil(ts / 60000); return i < prices.length ? { ts: i * 60000, price: prices[i] } : null; },
    addVolume: (map) => { if (fed) return; fed = true; for (const [k, v] of profile) map.set(k, v); },
  };
}

test('a valley locks after 3 scans in a row, at the third scan time', () => {
  const prices = Array(200).fill(300);   // price sits on the upper hump (tick 300, tick size 1)
  const e = new TodayLvn({ start: 0, end: 200 * 60000, bin: 4, tick: 1, maxWidthTicks: 60 });
  e.advance(fakeSource(prices, twoHumps()), 44 * 60000);
  assert.equal(e.zones.length, 1);
  assert.equal(e.zones[0].from, 40 * 60000);   // scans at 30, 35, 40 min
  assert.equal(e.zones[0].side, -1);           // below price
  const j = e.toJSON();
  assert.equal(j.zones.length, 1); assert.equal(j.nextScan, 45 * 60000);
});

test('no lock while price is inside the valley; locks once price leaves', () => {
  const prices = Array(200).fill(200);   // price inside the valley
  for (let i = 50; i < 200; i++) prices[i] = 320;
  const e = new TodayLvn({ start: 0, end: 200 * 60000, bin: 4, tick: 1, maxWidthTicks: 60 });
  e.advance(fakeSource(prices, twoHumps()), 49 * 60000);
  assert.equal(e.zones.length, 0);
  e.advance(fakeSource(prices, new Map()), 60 * 60000);
  assert.equal(e.zones.length, 1);
  assert.equal(e.zones[0].from, 50 * 60000);
});

test('locked zones stay even when the valley later fills in', () => {
  const prices = Array(300).fill(300);
  const e = new TodayLvn({ start: 0, end: 300 * 60000, bin: 4, tick: 1, maxWidthTicks: 60 });
  e.advance(fakeSource(prices, twoHumps()), 45 * 60000);
  assert.equal(e.zones.length, 1);
  for (let pt = 150; pt <= 250; pt++) e.vol.set(pt, 5000);   // valley filled
  e.advance(fakeSource(prices, new Map()), 120 * 60000);
  assert.equal(e.zones.length, 1);
  assert.equal(e.toJSON().watching.length, 0);
});
