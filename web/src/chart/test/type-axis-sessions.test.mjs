import test from 'node:test';
import assert from 'node:assert/strict';
import { markMode, setMarkMode, previousClose, highLow, bestQuote, axisLevels, spreadLabels } from '../types/axis-marks.js';
import { regularHours, inRegularHours, sessionBands, bandAt, runs, marketState, nextOpen, closedNote, fmtUntil } from '../types/sessions.js';
import { cmeSession, holidaysPayload } from '../../../../server/src/holidays.js';

const ist = s => Date.parse(s + '+05:30'), utc = s => Date.parse(s + 'Z');
const NIFTY = { root: 'NIFTY', provider: 'Dhan', tz: 'Asia/Kolkata' }, NQ = { root: 'NQ' }, GC = { root: 'GC' };

test('saved charts keep the last price label and line, and the old countdown switch', () => {
  assert.equal(markMode({}, 'last'), 'both');
  assert.equal(markMode({}, 'highLow'), 'off');
  assert.equal(markMode({ countdown: true }, 'countdown'), 'label');
  assert.equal(markMode({ countdown: false, axisMarks: { countdown: 'both' } }, 'countdown'), 'off');
  const s = {};
  setMarkMode(s, 'countdown', 'line'); assert.equal(markMode(s, 'countdown'), 'line'); assert.equal(s.countdown, true);
  setMarkMode(s, 'countdown', 'off'); assert.equal(s.countdown, false);
  s.countdown = true; // the toolbar switch brings the chosen style back
  assert.equal(markMode(s, 'countdown'), 'line');
  setMarkMode(s, 'last', 'off'); assert.equal(markMode(s, 'last'), 'off');
});
test('previous close is the last bar of the session before', () => {
  const bars = [['2026-12-28T15:25', 100], ['2026-12-29T09:15', 101], ['2026-12-29T15:25', 105], ['2026-12-30T09:15', 107]].map(([t, c]) => ({ t: ist(t), c, h: c + 1, l: c - 1 }));
  assert.equal(previousClose(bars, 'NIFTY', 300), 105);
  assert.equal(previousClose(bars.slice(3), 'NIFTY', 300), null);
  assert.equal(previousClose(bars, 'NIFTY', 86400), 105);
  assert.deepEqual(highLow(bars, 1, 2), { hi: 106, lo: 100 });
  const s = { axisMarks: { prevClose: 'label', highLow: 'line' } };
  assert.deepEqual(axisLevels({ s, bars, a: 1, b: 2, root: 'NIFTY', tf: 300, prevClose: 104.5 }).map(l => [l.id, l.price, l.line, l.label]),
    [['prevClose', 104.5, false, true], ['high', 106, true, false], ['low', 100, true, false]]);
});
test('best bid and ask ignore empty levels', () => {
  assert.deepEqual(bestQuote({ bids: [[99, 5], [98, 1]], asks: [[0, 0], [101, 2]] }), { bid: 99, ask: 101 });
  assert.deepEqual(bestQuote(null), { bid: null, ask: null });
});
test('labels move to the nearest free place', () => {
  // the last price holds 90–110; a label at 104 fits at 118 (below) or 82 (above): 118 is nearer
  assert.deepEqual(spreadLabels([104, 119, 300], 16, 0, 300, [[90, 110]]), [118, 134, 292]);
  assert.deepEqual(spreadLabels([5, 5], 16, 0, 20), [8, null]);
});

test('regular hours follow the exchange and the date', () => {
  assert.deepEqual(regularHours(ist('2026-12-30T10:00'), NIFTY), { tz: 'Asia/Kolkata', from: 555, to: 945 });
  assert.equal(regularHours(ist('2026-07-01T10:00'), NIFTY).to, 930);
  assert.equal(inRegularHours(utc('2026-12-30T14:30'), NQ), true); // 09:30 New York
  assert.equal(inRegularHours(utc('2026-12-30T14:29'), NQ), false);
  assert.equal(inRegularHours(utc('2026-12-30T21:00'), NQ), false); // 16:00
  assert.equal(inRegularHours(utc('2026-07-01T13:30'), NQ), true); // 09:30 in summer time
});
test('bands cover the CME day without a gap and wrap past midnight', () => {
  const at = s => bandAt(utc(s), sessionBands(NQ))?.name;
  assert.equal(at('2026-12-30T23:00'), 'Asia'); assert.equal(at('2026-12-31T07:59'), 'Asia');
  assert.equal(at('2026-12-31T08:00'), 'London'); assert.equal(at('2026-12-31T14:30'), 'New York');
  assert.equal(at('2026-12-31T22:30'), undefined); // 17:30, the daily break
  assert.deepEqual(runs([{ t: 1 }, { t: 1 }, { t: 0 }, { t: 2 }, { t: 1 }], 0, 9, t => t || null), [{ key: 1, from: 0, to: 1 }, { key: 2, from: 3, to: 3 }, { key: 1, from: 4, to: 4 }]);
});

const year = days => ({ years: { 2026: { status: 'published', days }, 2027: { status: 'published', days: [] } } });
test('a closed market says when it reopens', () => {
  const calendars = { NSE: year([{ date: '2026-12-25', name: 'Christmas', type: 'closed' }]), CME: year([]) };
  // Thursday 24 Dec 16:15 → Monday 28 Dec 09:15: 3 days 17 hours, past the holiday and the weekend
  assert.equal(closedNote(ist('2026-12-24T16:15'), NIFTY, calendars), 'Closed, reopens in 3d 17h');
  assert.equal(closedNote(ist('2026-12-25T10:00'), NIFTY, calendars), 'Closed for Christmas, reopens in 2d 23h');
  assert.equal(closedNote(ist('2026-12-24T10:00'), NIFTY, calendars), '');
  // the daily CME break: 17:20 New York, opens at 18:00
  assert.equal(closedNote(utc('2026-12-29T22:20'), NQ, calendars), 'Closed, reopens in 40m');
  assert.equal(closedNote(utc('2026-12-29T22:20'), NQ, null), 'Closed, reopens in 40m (holidays not checked)');
  assert.equal(fmtUntil(1), '1m');
});
test('the browser agrees with the server calendar for every half hour of 2026', () => {
  const now = Date.parse('2026-12-30T00:00Z'), { exchanges } = holidaysPayload(now);
  for (const [meta, product] of [[NQ, 'equity'], [GC, 'metals']]) {
    for (let t = Date.parse('2026-01-01T00:00Z'); t < Date.parse('2026-12-31T00:00Z'); t += 1800000) {
      assert.equal(marketState(t, meta, exchanges).open, cmeSession(t, product).open, product + ' ' + new Date(t).toISOString());
    }
  }
  assert.ok(nextOpen(Date.parse('2026-12-25T12:00Z'), NQ, exchanges).at > Date.parse('2026-12-25T12:00Z'));
});
