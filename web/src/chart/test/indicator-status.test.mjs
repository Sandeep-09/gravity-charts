import test from 'node:test';
import assert from 'node:assert/strict';
import { indicatorStatus, studyStatus, isEmptyResult } from '../indicator-status.js';
import { normalizeTfs, shownOn, supportsInterval } from '../indicator-visibility.js';

const facts = over => ({ tf: 300, bars: 100, seriesLoading: false, hasTape: true, hasVolume: true, hasOrders: true, hasBook: true, hasFootprint: () => true, ...over });
const ind = (def, result, over) => ({ def: { inputs: [], needs: ['bars'], ...def }, inputs: {}, visible: true, result, error: null, ...over });
const kind = (i, f) => indicatorStatus(i, facts(f))?.kind ?? null;
const empty = () => ({ plots: [{ values: [NaN, NaN] }], shapes: [] });

test('a working indicator has no status, or only its own note', () => {
  assert.equal(kind(ind({}, { plots: [{ values: [NaN, 1] }] })), null);
  assert.deepEqual(indicatorStatus(ind({}, { plots: [{ values: [1] }], status: 'Daily data' }), facts()), { kind: 'note', text: 'Daily data', detail: '', blocking: false });
});
test('each reason for showing nothing', () => {
  assert.equal(kind(ind({}, empty(), { visible: false })), 'hidden');
  assert.equal(kind(ind({ intervals: { max: 60 } }, null)), 'interval');
  assert.equal(kind(ind({}, null, { tfs: [60] })), 'interval');
  assert.equal(kind(ind({}, null, { error: 'boom' })), 'error');
  assert.equal(kind(ind({}, null), { bars: 0, seriesLoading: true }), 'loading');
  assert.equal(kind(ind({ needs: ['trades'] }, empty()), { tapeLoading: true }), 'loading');
  assert.equal(kind(ind({ needs: ['trades'] }, empty()), { hasTape: false }), 'needs-trades');
  assert.equal(kind(ind({ needs: ['footprint'] }, empty()), { hasVolume: false }), 'needs-trades');
  assert.equal(kind(ind({ needs: ['orders'] }, empty()), { hasOrders: false }), 'needs-orders');
  assert.equal(kind(ind({ needs: ['book'] }, empty()), { hasBook: false }), 'needs-book');
  assert.equal(kind(ind({}, { status: 'Loading CFTC report' })), 'loading');
  assert.equal(kind(ind({}, { shapes: [] })), 'empty');
});
test('not enough history names the numbers', () => {
  const s = indicatorStatus(ind({ inputs: [{ name: 'period', type: 'number' }] }, empty(), { inputs: { period: 200 } }), facts());
  assert.equal(s.kind, 'history'); assert.match(s.detail, /200 candles and 100 are loaded/);
  assert.equal(kind(ind({ minBars: () => 500 }, empty())), 'history');
});
test('an indicator can give its own reason and words', () => {
  assert.equal(indicatorStatus(ind({}, { ...empty(), reason: 'needs-orders' }), facts()).text, 'Needs order-by-order data');
  assert.equal(indicatorStatus(ind({}, { ...empty(), reason: { kind: 'unavailable', text: 'CME only' } }), facts()).text, 'CME only');
});
test('a one-row table is a message; more rows are a result', () => {
  assert.equal(isEmptyResult({ table: { rows: [['X', 'Unavailable']] } }), true);
  assert.equal(indicatorStatus(ind({}, { table: { rows: [['X', 'Unavailable']] } }), facts()).text, 'Unavailable');
  assert.equal(isEmptyResult({ table: { rows: [['a', 1], ['b', 2]] } }), false);
});
test('intervals: chosen by the user, or limited by the definition', () => {
  assert.equal(normalizeTfs([]), null); assert.deepEqual(normalizeTfs([300, 60, 60, 'x']), [60, 300]);
  assert.equal(shownOn(null, 5), true); assert.equal(shownOn([60], 5), false);
  assert.equal(supportsInterval({ needs: ['sessionBars'] }, 86400), false);
  assert.equal(studyStatus({ intervals: { max: 14400 } }, { visible: true, tf: 86400, hasVolume: true }).kind, 'interval');
});
