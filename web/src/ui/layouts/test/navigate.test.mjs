import test from 'node:test';
import assert from 'node:assert/strict';
import { rangeStart, zonedTime, zonedText, centreOffset, edgeOffset, fitSpacing, goTo, stopGoal } from '../navigate.js';
import { inRegularHours, regularBars, hoursBlocked, inGap, verticalMarks } from '../hours.js';

const utc = s => Date.parse(s + 'Z'), MIN = 60000;

test('range starts: session, week, and calendar months that end early', () => {
  // Friday 23 Oct 2026 15:00 UTC is 11:00 in New York (UTC-4): the session began Thursday 18:00 = 22:00 UTC
  assert.equal(rangeStart('1D', utc('2026-10-23T15:00'), 'NQ'), utc('2026-10-22T22:00'));
  assert.equal(rangeStart('5D', utc('2026-10-23T15:00'), 'NQ'), utc('2026-10-15T22:00'));
  // 10:00 IST: the NSE session began at 09:15 IST = 03:45 UTC
  assert.equal(rangeStart('1D', utc('2026-10-23T04:30'), 'NIFTY'), utc('2026-10-23T03:45'));
  assert.equal(rangeStart('1M', utc('2026-03-31T12:00'), 'NQ'), utc('2026-02-28T12:00'));
  assert.equal(rangeStart('3M', utc('2026-01-15T00:00'), 'NQ'), utc('2025-10-15T00:00'));
  assert.equal(rangeStart('1Y', utc('2028-02-29T00:00'), 'NQ'), utc('2027-02-28T00:00'));
  assert.equal(rangeStart('nope', 0, 'NQ'), null);
});
test('a typed date is read on the chart clock, on both sides of a clock change', () => {
  assert.equal(zonedTime('2026-10-23T09:30', 'America/New_York'), utc('2026-10-23T13:30'));
  assert.equal(zonedTime('2026-12-23T09:30', 'America/New_York'), utc('2026-12-23T14:30'));
  // New York leaves daylight time on 1 Nov 2026 at 06:00 UTC
  assert.equal(zonedTime('2026-11-01T00:30', 'America/New_York'), utc('2026-11-01T04:30'));
  assert.equal(zonedTime('2026-11-01T03:00', 'America/New_York'), utc('2026-11-01T08:00'));
  assert.equal(zonedTime('2026-10-23T09:15', 'Asia/Kolkata'), utc('2026-10-23T03:45'));
  assert.equal(zonedTime('2026-10-23', 'UTC'), utc('2026-10-23T00:00'));
  assert.equal(zonedTime('', 'UTC'), null);
  assert.equal(zonedText(utc('2026-10-23T03:45'), 'Asia/Kolkata'), '2026-10-23T09:15');
});
test('view maths', () => {
  // 100 bars of 10 px on 400 px: 40 fit. Bar 50 in the middle leaves 20 bars right of it, up to bar 70: 29 before the last.
  assert.equal(centreOffset(50, 100, 400, 10), -29);
  // the right edge at the start of a slot after the last bar (index 100) = no empty bars
  assert.equal(edgeOffset(100, 100), 0); assert.equal(edgeOffset(60, 100), -40);
  assert.equal(fitSpacing(95, 1000), 10); assert.equal(fitSpacing(5000, 1000), 1); assert.equal(fitSpacing(0, 9000), 420);
});
test('regular hours: NQ 9:30 to 16:00, GC 8:20 to 13:30, by any overlap', () => {
  const at = (s, min, root = 'NQ') => inRegularHours(utc(s), min * MIN, root);
  assert.equal(at('2026-10-23T13:25', 5), false); // 9:25-9:30
  assert.equal(at('2026-10-23T13:30', 5), true);
  assert.equal(at('2026-10-23T19:55', 5), true);  // 15:55-16:00
  assert.equal(at('2026-10-23T20:00', 5), false);
  assert.equal(at('2026-10-23T13:00', 60), true); // 9:00-10:00 holds the open
  assert.equal(at('2026-12-23T14:30', 5), true);  // winter time
  assert.equal(at('2026-12-23T13:30', 5), false);
  assert.equal(at('2026-10-23T12:20', 5, 'GC'), true); assert.equal(at('2026-10-23T17:30', 5, 'GC'), false);
  const day = Array.from({ length: 288 }, (_, i) => ({ t: utc('2026-10-23T00:00') + i * 5 * MIN }));
  assert.equal(regularBars(day, 5 * MIN, 'NQ').length, 78); // 6.5 hours of 5 minutes
});
test('symbols and intervals without a separate session say why', () => {
  assert.equal(hoursBlocked('NQ', 300), null);
  assert.match(hoursBlocked('NIFTY', 300), /NSE/); assert.match(hoursBlocked('NQ', 86400), /Daily/); assert.match(hoursBlocked('NQ', 5), /1 minute/);
});
test('gaps between shown candles', () => {
  const bars = [{ t: 0 }, { t: 10 }, { t: 50 }];
  assert.deepEqual([-1, 0, 9, 19, 20, 49, 50, 59, 60].map(t => inGap(bars, t, 10)), [true, false, false, false, true, true, false, false, true]);
  assert.equal(inGap([], 5, 10), true);
});
test('vertical grid marks: hours, local days, months', () => {
  const h = 60 * MIN;
  assert.deepEqual(verticalMarks([0, 30 * MIN, h, h + 30 * MIN, 2 * h], h, 'UTC'), [2, 4]);
  // midnight in Kolkata is 18:30 UTC
  assert.deepEqual(verticalMarks([utc('2026-10-23T18:00'), utc('2026-10-23T18:30'), utc('2026-10-23T19:00')], 24 * h, 'Asia/Kolkata'), [1]);
  assert.deepEqual(verticalMarks([utc('2026-10-31T00:00'), utc('2026-11-01T00:00')], 0, 'UTC'), [1]);
});
test('a goal pages history in until it is reached, and stops when the user moves the chart', async () => {
  const fake = () => {
    const ch = { s: { root: 'NQ', tf: 60, spacing: 10 }, el: { isConnected: true }, plotW: 400, spacing: 10, ro: 5, clampView() {}, invalidate() {}, emit() {},
      get bars() { return this.series.bars; }, idxAtTime(t) { return this.bars.findIndex(b => b.t >= t); } };
    ch.series = { ready: true, hasMore: true, buffer: null, pages: 0, bars: [{ t: 300 }, { t: 400 }], loadMore() { this.pages++; const f = this.bars[0].t; if (f > 0) this.bars = [{ t: f - 100 }, ...this.bars]; else this.hasMore = false; } };
    return ch;
  };
  const ch = fake(), reached = await new Promise(r => goTo(ch, { kind: 'date', t: 100 }, r));
  assert.equal(reached, true); assert.equal(ch.series.pages, 2);
  assert.equal(ch.ro, 0 - 3 + 20); // bar 0 of 4, 40 bars on screen
  const far = fake(); assert.equal(await new Promise(r => goTo(far, { kind: 'date', t: -500 }, r)), false);
  const moved = fake(); let done = false; goTo(moved, { kind: 'date', t: 0 }, () => { done = true; }); stopGoal(moved);
  await new Promise(r => setTimeout(r, 300)); assert.equal(done, false); assert.equal(moved.series.pages, 1);
});
