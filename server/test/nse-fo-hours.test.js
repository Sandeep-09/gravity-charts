import test from 'node:test';
import assert from 'node:assert/strict';
import { nseSession } from '../src/nse-session.js';
const at = (date, time) => Date.parse(`${date}T${time}:00+05:30`);
const open = (date, time, segment) => nseSession(at(date, time), undefined, segment).open;
test('F&O closes at 15:45 from 7 December 2026 while cash keeps 15:30', () => {
  assert.equal(open('2026-12-30', '15:44', 'fo'), true);
  assert.equal(open('2026-12-30', '15:45', 'fo'), false);
  assert.equal(open('2026-12-30', '15:29'), true);
  assert.equal(open('2026-12-30', '15:30'), false);
});
test('older days keep the F&O hours they traded', () => {
  assert.equal(open('2026-12-04', '15:39', 'fo'), true);
  assert.equal(open('2026-12-04', '15:40', 'fo'), false);
  assert.equal(open('2026-07-31', '15:30', 'fo'), false);
});
test('F&O hours still respect holidays and weekends', () => {
  assert.equal(open('2027-01-26', '15:35', 'fo'), false);
  assert.equal(open('2027-01-02', '15:35', 'fo'), false);
});
test('the browser and server agree on closing times', async () => {
  const { regularClose } = await import('../src/nse-session.js');
  const { nseClose } = await import('../../web/src/data/nse-hours.js');
  for (const date of ['2026-07-31', '2026-08-03', '2026-12-04', '2026-12-07', '2027-06-01']) {
    assert.equal(nseClose(date, true), regularClose(date, 'fo'), date);
    assert.equal(nseClose(date), regularClose(date), date);
  }
});
