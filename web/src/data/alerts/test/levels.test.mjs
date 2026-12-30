import test from 'node:test';
import assert from 'node:assert/strict';
import { computeSuggestedLevels, computeValueAreaFromRows, profileFromBarFootprints } from '../levels.js';
import { tradingDayStart } from '../../../indicators/lib/session.js';

const HOUR = 3600000;
const MIN = 60000;

test('computeValueAreaFromRows follows CONTRACT.md POC and tie-goes-below rule', () => {
  // Totals by tick: 100->10, 101->20, 102->50, 103->20, 104->10; total=110, 70% = 77.
  // Start at POC=102 (acc=50). Compare below=101 (20) vs above=103 (20): tie -> below (101), acc=70.
  // Next compare below=100 (10) vs above=103 (20): above (103), acc=90 >= 77. Stop.
  const rows = [
    [104, 4, 6],
    [100, 3, 7],
    [102, 20, 30],
    [103, 12, 8],
    [101, 11, 9],
  ];
  const va = computeValueAreaFromRows(rows, 0.7);
  assert.deepEqual(va, { poc: 102, val: 101, vah: 103, total: 110 });

  // Tie with smaller VA fraction (60% of 110 = 66): after adding 101 (acc=70 >= 66), stops with vah=102, val=101!
  const va60 = computeValueAreaFromRows(rows, 0.6);
  assert.deepEqual(va60, { poc: 102, val: 101, vah: 102, total: 110 });

  assert.equal(computeValueAreaFromRows([]), null);
});

test('CME prior session high/low and profile levels match hand-worked numbers', () => {
  // Two complete CME sessions (winter day numbers 20100 and 20101)
  const s1 = tradingDayStart(20100, 'NQ');
  const s2 = tradingDayStart(20101, 'NQ');
  const bars = [
    { t: s1, o: 29900, h: 30120.5, l: 29810.25, c: 30000, v: 500 },
    { t: s1 + 5 * MIN, o: 30000, h: 30080, l: 29950, c: 30040, v: 400 },
    { t: s2, o: 30050, h: 30200, l: 30010, c: 30150, v: 300 },
    { t: s2 + 5 * MIN, o: 30150, h: 30250, l: 30100, c: 30210, v: 350 },
  ];
  const sessionProfile = { status: 'ready', tick: 0.25, poc: 120400, vah: 120600, val: 120200, total: 1000 };
  const levels = computeSuggestedLevels({
    root: 'NQ',
    meta: { tick: 0.25, decimals: 2 },
    bars,
    tf: 300,
    sessionProfile,
  });
  const byId = Object.fromEntries(levels.map(l => [l.id, l]));
  assert.equal(byId.priorHigh.available, true);
  assert.equal(byId.priorHigh.price, 30120.5);
  assert.equal(byId.priorLow.available, true);
  assert.equal(byId.priorLow.price, 29810.25);
  assert.equal(byId.poc.price, 30100);
  assert.equal(byId.vah.price, 30150);
  assert.equal(byId.val.price, 30050);
});

test('mid-session history leaves prior high/low unavailable (never substitutes current session)', () => {
  const s1 = tradingDayStart(20100, 'NQ');
  const s2 = tradingDayStart(20101, 'NQ');
  // Bars start 3 hours into s1 -> s1 is NOT whole -> prior session for s2 cannot be established!
  const bars = [
    { t: s1 + 3 * HOUR, o: 29900, h: 30100, l: 29800, c: 30000, v: 200 },
    { t: s2, o: 30010, h: 30200, l: 29990, c: 30150, v: 200 },
  ];
  const levels = computeSuggestedLevels({ root: 'NQ', meta: { tick: 0.25, decimals: 2 }, bars, tf: 300 });
  const byId = Object.fromEntries(levels.map(l => [l.id, l]));
  assert.equal(byId.priorHigh.available, false);
  assert.equal(byId.priorHigh.price, null);
  assert.equal(byId.priorLow.available, false);
  assert.match(byId.priorHigh.reason, /Prior session/i);
});

test('NSE 09:15 IST session and index symbol (NIFTY_SPOT) disables volume profile with clear reason', () => {
  const s1 = tradingDayStart(20100, 'NIFTY_SPOT');
  const s2 = tradingDayStart(20101, 'NIFTY_SPOT');
  const bars = [
    { t: s1, o: 24000, h: 24250.5, l: 23950.1, c: 24180, v: 0 },
    { t: s1 + 5 * MIN, o: 24180, h: 24200, l: 24100, c: 24150, v: 0 },
    { t: s2, o: 24160, h: 24300, l: 24140, c: 24280, v: 0 },
  ];
  const levels = computeSuggestedLevels({
    root: 'NIFTY_SPOT',
    meta: { tick: 0.05, decimals: 2, kind: 'INDEX', volumeAvailable: false },
    bars,
    tf: 300,
    sessionProfile: { status: 'ready', tick: 0.05, poc: 484000, vah: 485000, val: 483000, total: 100 },
  });
  const byId = Object.fromEntries(levels.map(l => [l.id, l]));
  assert.equal(byId.priorHigh.available, true);
  assert.equal(byId.priorHigh.price, 24250.5);
  assert.equal(byId.priorLow.price, 23950.1);
  // Index symbols have price only -> volume profile levels MUST stay disabled
  for (const k of ['poc', 'vah', 'val']) {
    assert.equal(byId[k].available, false, k);
    assert.equal(byId[k].price, null, k);
    assert.match(byId[k].reason, /Index/i);
  }
});

test('footprint fallback computes POC/VAH/VAL when session open is loaded', () => {
  const s1 = tradingDayStart(20100, 'NQ');
  const bars = [
    { t: s1, o: 100, h: 102, l: 99, c: 101, v: 60, fp: [[400, 5, 5], [402, 20, 30]] },
    { t: s1 + 5 * MIN, o: 101, h: 102, l: 100, c: 101, v: 50, fp: [[401, 11, 9], [403, 12, 8], [404, 4, 6]] },
  ];
  const fp = profileFromBarFootprints(bars, 0.25, 0.7);
  assert.deepEqual({ poc: fp.poc, val: fp.val, vah: fp.vah, total: fp.total }, { poc: 402, val: 401, vah: 403, total: 110 });

  const levels = computeSuggestedLevels({ root: 'NQ', meta: { tick: 0.25, decimals: 2 }, bars, tf: 300 });
  const byId = Object.fromEntries(levels.map(l => [l.id, l]));
  assert.equal(byId.poc.available, true);
  assert.equal(byId.poc.price, 100.5);   // 402 * 0.25
  assert.equal(byId.val.price, 100.25);  // 401 * 0.25
  assert.equal(byId.vah.price, 100.75);  // 403 * 0.25
});
