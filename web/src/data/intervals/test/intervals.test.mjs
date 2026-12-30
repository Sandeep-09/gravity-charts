import test from 'node:test';
import assert from 'node:assert/strict';
import { ALL_TFS, EXTRA_TFS, MONTH, TFS, WEEK, YEAR, barTime, nextBarTime, tfLabel, tfLong, tradeInterval } from '../../../util.js';
import { baseInterval, isInterval, parseInterval } from '../parse.js';

const iso = (t) => new Date(t).toISOString().slice(0, 16);
const at = (s, tf, root = 'NQ') => iso(barTime(Date.parse(s + 'Z'), tf, root));
const next = (s, tf, root = 'NQ') => iso(nextBarTime(Date.parse(s + 'Z'), tf, root));

test('the stored intervals are unchanged and extras are only added beside them', () => {
  assert.deepEqual(TFS, [1, 5, 10, 15, 30, 60, 120, 180, 300, 600, 900, 1800, 3600, 7200, 14400, 86400]);
  assert.ok(EXTRA_TFS.every((tf) => !TFS.includes(tf) && isInterval(tf)));
  assert.equal(ALL_TFS.length, TFS.length + EXTRA_TFS.length);
  assert.deepEqual(TFS.map(tfLabel), ['1s', '5s', '10s', '15s', '30s', '1m', '2m', '3m', '5m', '10m', '15m', '30m', '1h', '2h', '4h', '1D']);
  assert.deepEqual([1, 60, 7200, 86400].map(tfLong), ['1 second', '1 minute', '2 hours', '1 day']);
});

test('stored intervals keep their old bar times', () => {
  const ts = Date.parse('2026-12-30T13:47:33.250Z');
  for (const tf of TFS.slice(0, -1)) assert.equal(barTime(ts, tf, 'NQ'), Math.floor(ts / (tf * 1000)) * tf * 1000, tfLabel(tf));
  assert.equal(at('2026-10-21T15:00', 86400), '2026-10-20T22:00');
  // NSE: 13:47 UTC is 19:17 in India; from the 03:45 UTC open, 1h bars start at :45
  assert.equal(at('2026-10-21T05:00', 3600, 'NIFTY'), '2026-10-21T04:45');
  assert.equal(at('2026-10-21T05:00', 14400, 'NIFTY'), '2026-10-21T03:45');
});

test('new intraday intervals count from the session open', () => {
  // Wednesday 21 October 2026: CME opened 22:00 UTC on the 20th (18:00 New York)
  assert.equal(at('2026-10-21T00:10', 2700), '2026-10-20T23:30');   // 22:00 22:45 23:30 | 00:15
  assert.equal(at('2026-10-21T00:20', 2700), '2026-10-21T00:15');
  assert.equal(at('2026-10-21T02:59', 5400), '2026-10-21T02:30');   // 22:00 23:30 01:00 02:30
  assert.equal(at('2026-10-21T10:30', 21600), '2026-10-21T10:00');  // 22 04 10 16
  assert.equal(at('2026-10-21T13:59', 28800), '2026-10-21T06:00');  // 22 06 14
  assert.equal(at('2026-10-21T10:30', 43200), '2026-10-21T10:00');
  // winter: the open is 23:00 UTC
  assert.equal(at('2026-12-30T04:59', 21600), '2026-12-29T23:00');
  // NSE opens 09:15 in India, 03:45 UTC
  assert.equal(at('2026-10-21T05:20', 2700, 'NIFTY'), '2026-10-21T05:15'); // 03:45 04:30 05:15
  assert.equal(at('2026-10-21T05:20', 5400, 'NIFTY'), '2026-10-21T05:15');
  assert.equal(barTime(Date.parse('2026-10-21T03:45:50Z'), 45, 'NIFTY'), Date.parse('2026-10-21T03:45:45Z'));
});

test('an interval that does not divide the day is cut at the next session', () => {
  // 7h bars: 22:00, 05:00, 12:00, 19:00, then the next session at 22:00
  assert.equal(at('2026-10-21T21:00', 25200), '2026-10-21T19:00');
  assert.equal(next('2026-10-21T19:00', 25200), '2026-10-21T22:00');
  assert.equal(next('2026-10-21T12:00', 25200), '2026-10-21T19:00');
  assert.equal(next('2026-10-21T14:00', 28800), '2026-10-21T22:00');
  assert.equal(next('2026-10-21T14:00', 300), '2026-10-21T14:05');
});

test('weeks start on Monday, months and quarters on the exchange date', () => {
  assert.equal(at('2026-10-21T15:00', WEEK), '2026-10-18T22:00');   // Sunday evening is Monday's session
  assert.equal(at('2026-10-18T22:00', WEEK), '2026-10-18T22:00');
  assert.equal(at('2026-10-16T20:59', WEEK), '2026-10-11T22:00');
  assert.equal(next('2026-10-18T22:00', WEEK), '2026-10-25T22:00');
  assert.equal(at('2026-10-21T15:00', WEEK, 'NIFTY'), '2026-10-19T03:45');
  assert.equal(at('2026-10-21T15:00', MONTH), '2026-09-30T22:00');
  assert.equal(at('2026-09-30T22:30', MONTH), '2026-09-30T22:00', 'the evening before belongs to October');
  assert.equal(at('2026-09-30T20:00', MONTH), '2026-08-31T22:00');
  assert.equal(at('2026-12-30T15:00', 3 * MONTH), '2026-09-30T22:00');
  assert.equal(at('2026-12-30T15:00', YEAR), '2025-12-31T23:00');
  assert.equal(next('2026-09-30T22:00', MONTH), '2026-10-31T22:00');
  assert.equal(at('2026-10-21T05:00', MONTH, 'NIFTY'), '2026-10-01T03:45');
});

test('three-day bars hold three weekdays, whatever the weekend does', () => {
  // 1 January 1970 was a Thursday, so weekday 0 is Monday 29 December 1969 and groups count from there.
  // Monday 19 October 2026 is 2964 weeks later: weekday 14820 = 3 x 4940, so a group starts on it.
  assert.equal((Date.UTC(2026, 9, 19) - Date.UTC(1969, 11, 29)) / 86400000 / 7, 2964);
  const starts = [19, 20, 21, 22, 23, 26, 27, 28].map((d) => barTime(Date.UTC(2026, 9, d, 6), 3 * 86400, 'NIFTY'));
  assert.deepEqual(starts.map((t) => new Date(t).getUTCDate()), [19, 19, 19, 22, 22, 22, 27, 27]);
  assert.equal(iso(barTime(Date.UTC(2026, 9, 24, 6), 3 * 86400, 'NIFTY')), '2026-10-22T03:45', 'a Saturday session joins the Friday');
  assert.equal(next('2026-10-22T03:45', 3 * 86400, 'NIFTY'), '2026-10-27T03:45');
});

test('labels for built intervals', () => {
  assert.deepEqual([45, 90, 2700, 5400, 43200, 3 * 86400, WEEK, 2 * WEEK, MONTH, 3 * MONTH, YEAR, 'tick:100', 'range:10'].map(tfLabel),
    ['45s', '90s', '45m', '90m', '12h', '3D', '1W', '2W', '1M', '3M', '1Y', '100T', '10R']);
  assert.deepEqual([5400, WEEK, 3 * MONTH, 2 * YEAR, 'tick:1', 'tick:100', 'range:10'].map(tfLong),
    ['90 minutes', '1 week', '3 months', '2 years', '1 trade', '100 trades', '10 ticks range']);
  assert.deepEqual(tradeInterval('range:40'), { kind: 'range', size: 40 });
  for (const bad of ['tick:0', 'tick:1.5', 'tick:', 'range:9999999', 100, null, 'x']) assert.equal(tradeInterval(bad), null);
});

test('typed intervals', () => {
  const ok = { 45: 2700, '45s': 45, '90m': 5400, '6h': 21600, '24h': 86400, D: 86400, '3 days': 3 * 86400, '1w': WEEK, M: MONTH, m: 60, '3M': 3 * MONTH, '12M': YEAR, '1y': YEAR, '100T': 'tick:100', '1000 ticks': 'tick:1000', '10r': 'range:10', '7 min': 420 };
  for (const [text, tf] of Object.entries(ok)) assert.deepEqual(parseInterval(text), { tf, error: null }, text);
  for (const text of ['', '0m', '-5m', '1.5h', '36h', '30D', '60D', '30W', '11Y', '5x', '9999999T', '5m;alert(1)', null]) {
    const r = parseInterval(text); assert.equal(r.tf, null, String(text)); assert.ok(r.error.length > 5);
  }
});

test('each interval is requested as the longest stored one that divides it', () => {
  for (const tf of TFS) assert.equal(baseInterval(tf, 'NQ'), tf);
  assert.deepEqual([2, 45, 2700, 5400, 21600, 25200, 43200, WEEK, YEAR].map((tf) => baseInterval(tf, 'NQ')), [1, 15, 900, 1800, 3600, 3600, 3600, 86400, 86400]);
  assert.deepEqual([21600, 28800, 43200].map((tf) => baseInterval(tf, 'NIFTY')), [7200, 14400, 14400]);
  for (const bad of [0, -60, 1.5, NaN, 100000, null, 'abc']) assert.equal(isInterval(bad), false, String(bad));
});
