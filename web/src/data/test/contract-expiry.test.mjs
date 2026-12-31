import test from 'node:test';
import assert from 'node:assert/strict';
import { contractExpiry, contractNote } from '../contract-expiry.js';

const day = s => Date.parse(s + 'T12:00:00Z'), iso = t => t == null ? null : new Date(t).toISOString().slice(0, 10);
test('scheduled last days of the CME contracts and the given NSE expiry', () => {
  const now = day('2026-12-31');
  assert.equal(iso(contractExpiry({ symbol: 'NQH7' }, now)), '2027-03-19');
  assert.equal(iso(contractExpiry({ symbol: 'NQZ6' }, now)), '2026-12-18');
  assert.equal(iso(contractExpiry({ symbol: 'GCG7' }, now)), '2027-02-24');
  assert.equal(iso(contractExpiry({ symbol: 'NQH0' }, day('2029-11-01'))), '2030-03-15');
  assert.equal(iso(contractExpiry({ symbol: 'NIFTYF7', expiry: '2027-01-26' }, now)), '2027-01-26');
  for (const symbol of ['NQ', 'NQ-mock', 'NIFTYF7', undefined]) assert.equal(contractExpiry({ symbol }, now), null);
});
test('the chip speaks up only in the last ten days', () => {
  assert.equal(contractNote({ symbol: 'NQH7' }, day('2026-12-31')).text, ''); assert.match(contractNote({ symbol: 'NQH7' }, day('2026-12-31')).tip, /Expires 19 Mar 2027, in 78 days/);
  assert.equal(contractNote({ symbol: 'NQH7' }, day('2027-03-11')).text, '8d left'); assert.equal(contractNote({ symbol: 'NQH7' }, day('2027-03-19')).text, 'expires today'); assert.equal(contractNote({ symbol: 'NQH7' }, day('2027-03-22')).text, 'expired');
  assert.deepEqual(contractNote({ symbol: 'ABC' }), { text: '', tip: 'Front contract', soon: false });
});
