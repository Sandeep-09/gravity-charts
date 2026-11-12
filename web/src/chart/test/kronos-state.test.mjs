import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchKronos, kronosEligible, kronosKey } from '../kronos-client.js';

const bars = [{ t: 1000 }, { t: 2000 }];
const okFetch = (d = { forecast: [{ t: 3000, close: 1 }] }) => {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    return { ok: true, status: 200, json: async () => d };
  };
  fn.calls = calls;
  return fn;
};

test('a timeframe outside 300/3600 is idle and never fetches', async () => {
  const fetchImpl = okFetch();
  const r = await fetchKronos({ root: 'NQ', tf: 60, bars, enabled: true, fetchImpl });
  assert.equal(r.status, 'idle');
  assert.equal(fetchImpl.calls.length, 0);
});

test('the study being off is idle and never fetches', async () => {
  const fetchImpl = okFetch();
  const r = await fetchKronos({ root: 'NQ', tf: 300, bars, enabled: false, fetchImpl });
  assert.equal(r.status, 'idle');
  assert.equal(fetchImpl.calls.length, 0);
});

test('a 5m chart with the study on returns ready with the request key', async () => {
  const fetchImpl = okFetch();
  const r = await fetchKronos({ root: 'NQ', tf: 300, bars, enabled: true, fetchImpl });
  assert.equal(r.status, 'ready');
  assert.equal(r.key, 'NQ:300:2000:30');
  assert.match(fetchImpl.calls[0], /symbol=NQ&tf=300/);
});

test('the key changes when the horizon changes', () => {
  assert.notEqual(kronosKey('NQ', 300, bars, 30), kronosKey('NQ', 300, bars, 10));
});

test('the key changes when a new bar closes', () => {
  assert.notEqual(kronosKey('NQ', 300, bars), kronosKey('NQ', 300, [...bars, { t: 3000 }]));
});

test('a network failure becomes an error state, not a throw', async () => {
  const fetchImpl = async () => { throw new Error('boom'); };
  const r = await fetchKronos({ root: 'NQ', tf: 300, bars, enabled: true, fetchImpl });
  assert.equal(r.status, 'error');
  assert.match(r.error, /boom/);
});

test('a 503 body surfaces the server message', async () => {
  const fetchImpl = async () => ({
    ok: false, status: 503, json: async () => ({ error: 'kronos service unreachable' }),
  });
  const r = await fetchKronos({ root: 'GC', tf: 3600, bars, enabled: true, fetchImpl });
  assert.equal(r.status, 'error');
  assert.match(r.error, /unreachable/);
});

test('eligibility is exactly 5m and 1h', () => {
  assert.equal(kronosEligible(300, true), true);
  assert.equal(kronosEligible(3600, true), true);
  assert.equal(kronosEligible(900, true), false);
});
