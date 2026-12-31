import test from 'node:test';
import assert from 'node:assert/strict';
import { registerSymbolMeta } from '../../../util.js';
import {
  computePeriodReturn,
  evaluatePeriodSupport,
  lastBarAtOrBefore,
  sessionOHLCFromBars,
} from '../periods.js';

const HOUR = 3600000;
const DAY = 86400000;

registerSymbolMeta({ id: 'EQ:TEST', root: 'EQ:TEST', provider: 'Dhan', tz: 'Asia/Kolkata', kind: 'EQ' });

const approx = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `expected ${b} ± ${eps}, got ${a}`);

function makeSeries(startTs, count, stepMs, closeFn) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const c = closeFn(i);
    out.push({ t: startTs + i * stepMs, o: c, h: c + 1, l: c - 1, c, v: 100 });
  }
  return out;
}

test('session-only watchlist data enables ONLY 1D and disables longer periods with clear reasons', () => {
  const items = [
    { id: 'EQ:TEST', root: 'EQ:TEST', last: 2948.4, prevClose: 2882.0, chgPct: null },
  ];
  const statuses = evaluatePeriodSupport(items, null);
  const byId = Object.fromEntries(statuses.map(s => [s.id, s]));

  assert.equal(byId.session.supported, true);
  assert.equal(byId.session.covered, 1);
  // Hand-worked: (2948.4 - 2882.0) / 2882.0 * 100 = 66.4 / 2882 * 100 = 2.3039555863983344
  approx(computePeriodReturn(items[0], 'session').value, (66.4 / 2882.0) * 100, 1e-9);

  for (const id of ['1H', '1W', '1M', '3M', 'YTD', '1Y']) {
    assert.equal(byId[id].supported, false, `${id} must be disabled without bars`);
    assert.match(byId[id].reason, /bar history|session change only/i);
  }
});

test('3-day hourly bars enable 1D and 1H with hand-worked return and disable 1W..1Y', () => {
  const end = Date.parse('2026-12-30T14:15:00+05:30');
  // 73 hourly bars spanning exactly 72 hours (3 days), close increases from 100 to 172 (+1 per bar)
  const bars = makeSeries(end - 72 * HOUR, 73, HOUR, i => 100 + i);
  const item = { id: 'EQ:TEST', root: 'EQ:TEST', last: 172, prevClose: 160, chgPct: 7.5 };

  // 1H back = bar index 71 (close = 171); return = (172 - 171) / 171 * 100 = 0.5847953216...
  const r1h = computePeriodReturn(item, '1H', bars);
  approx(r1h.value, (1 / 171) * 100, 1e-9);
  assert.equal(r1h.base, 171);

  const statuses = evaluatePeriodSupport([item], new Map([['EQ:TEST', bars]]));
  const byId = Object.fromEntries(statuses.map(s => [s.id, s]));
  assert.equal(byId.session.supported, true);
  assert.equal(byId['1H'].supported, true);
  assert.equal(byId['1W'].supported, false);
  assert.match(byId['1W'].reason, /3 days.*7 days/);
  assert.equal(byId['1M'].supported, false);
  assert.equal(byId.YTD.supported, false);
  assert.equal(byId['1Y'].supported, false);
});

test('45-day hourly bars mid-year enable 1D, 1H, 1W, 1M and keep YTD blank rather than wrong', () => {
  const end = Date.parse('2026-06-15T15:00:00+05:30');
  const count = 45 * 24 + 1;
  // Close = 1000 + i
  const bars = makeSeries(end - 45 * DAY, count, HOUR, i => 1000 + i);
  const latest = bars[bars.length - 1].c; // 1000 + 1080 = 2080
  const item = { id: 'EQ:TEST', root: 'EQ:TEST', last: latest, prevClose: 2060 };

  // 1W = 168h back -> index 1080 - 168 = 912 -> close = 1912 -> (2080 - 1912) / 1912 * 100
  approx(computePeriodReturn(item, '1W', bars).value, ((2080 - 1912) / 1912) * 100, 1e-9);
  // 1M = 720h back -> index 1080 - 720 = 360 -> close = 1360 -> (2080 - 1360) / 1360 * 100
  approx(computePeriodReturn(item, '1M', bars).value, ((2080 - 1360) / 1360) * 100, 1e-9);
  // YTD: bars start May 1, after Jan 1 -> MUST be null!
  const ytd = computePeriodReturn(item, 'YTD', bars);
  assert.equal(ytd.value, null);
  assert.match(ytd.reason, /2026-01-01/);

  const statuses = evaluatePeriodSupport([item], new Map([['EQ:TEST', bars]]));
  const supportedIds = statuses.filter(s => s.supported).map(s => s.id);
  assert.deepEqual(supportedIds, ['session', '1H', '1W', '1M']);
});

test('daily bars spanning across New Year compute exact YTD and disable 1H (coarser interval)', () => {
  // Daily bars from 2025-12-30 to 2026-02-15 (48 daily bars)
  const start = Date.parse('2025-12-30T09:15:00+05:30');
  const bars = [
    { t: start, o: 98, h: 101, l: 97, c: 100, v: 500 },                 // 2025-12-30
    { t: start + DAY, o: 100, h: 106, l: 99, c: 105, v: 500 },          // 2025-12-31 (prior year close = 105)
    { t: start + 2 * DAY, o: 106, h: 110, l: 105, c: 108, v: 500 },     // 2026-01-01
    { t: start + 47 * DAY, o: 120, h: 128, l: 119, c: 126, v: 500 },    // 2026-02-15 (latest = 126)
  ];
  const item = { id: 'EQ:TEST', root: 'EQ:TEST', last: 126, prevClose: 120 };

  // Hand-worked YTD: (126 - 105) / 105 * 100 = 20.0%
  const ytd = computePeriodReturn(item, 'YTD', bars);
  approx(ytd.value, 20, 1e-9);
  assert.equal(ytd.base, 105);

  // 1H MUST be disabled on daily bars!
  const h1 = computePeriodReturn(item, '1H', bars);
  assert.equal(h1.value, null);
  assert.match(h1.reason, /coarser interval/);

  const statuses = evaluatePeriodSupport([item], new Map([['EQ:TEST', bars]]));
  const byId = Object.fromEntries(statuses.map(s => [s.id, s]));
  assert.equal(byId['1H'].supported, false);
  assert.equal(byId.YTD.supported, true);
  assert.equal(byId['1M'].supported, true);
});

test('sessionOHLCFromBars refuses mid-session history and handles full session & gaps', () => {
  const openTs = Date.parse('2026-12-30T09:15:00+05:30');
  const midSession = [
    { t: openTs + 60 * 60000, o: 105, h: 110, l: 104, c: 108, v: 200 },
    { t: openTs + 120 * 60000, o: 108, h: 112, l: 107, c: 111, v: 300 },
  ];
  const midRes = sessionOHLCFromBars(midSession, 'EQ:TEST');
  assert.equal(midRes.covered, false);
  assert.equal(midRes.open, null);
  assert.match(midRes.reason, /mid-session/i);

  // Mid-session bars with NO feed prevClose also leave session return null (never fake!)
  const midRet = computePeriodReturn({ id: 'EQ:TEST', root: 'EQ:TEST', last: 111 }, 'session', midSession);
  assert.equal(midRet.value, null);

  // Full session starting at 09:15 IST with a gap between 09:15 and 11:15
  const fullSession = [
    { t: openTs, o: 100, h: 106, l: 99, c: 104, v: 400 },
    { t: openTs + 120 * 60000, o: 104, h: 115, l: 102, c: 110, v: 600 },
  ];
  const fullRes = sessionOHLCFromBars(fullSession, 'EQ:TEST');
  assert.equal(fullRes.covered, true);
  assert.equal(fullRes.open, 100);
  assert.equal(fullRes.high, 115);
  assert.equal(fullRes.low, 99);
  assert.equal(fullRes.close, 110);
  assert.equal(fullRes.volume, 1000);

  // Session return from open-anchored bars is marked estimate when prevClose absent: (110 - 100) / 100 * 100 = 10%
  const openRet = computePeriodReturn({ id: 'EQ:TEST', root: 'EQ:TEST', last: 110 }, 'session', fullSession);
  approx(openRet.value, 10, 1e-9);
  assert.equal(openRet.estimate, true);

  // Empty & single-bar edge cases
  assert.equal(sessionOHLCFromBars([], 'EQ:TEST').covered, false);
  assert.equal(sessionOHLCFromBars([{ t: openTs, o: 100, h: 102, l: 99, c: 101, v: 50 }], 'EQ:TEST').covered, true);
  assert.equal(lastBarAtOrBefore([], 1000), null);
});
