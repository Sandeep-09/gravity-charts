import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionProfileRange, SessionProfiles } from '../session-profile.js';

test('session ranges respect both DST changes and instrument RTH hours', () => {
  const spring = sessionProfileRange(Date.parse('2026-03-08T12:00:00Z'), {});
  assert.equal(new Date(spring.start).toISOString(), '2026-03-07T23:00:00.000Z');
  assert.equal(spring.end - spring.start, 23 * 3600000);
  const fall = sessionProfileRange(Date.parse('2026-11-01T12:00:00Z'), {});
  assert.equal(fall.end - fall.start, 25 * 3600000);
  const nq = sessionProfileRange(Date.parse('2026-10-22T02:00:00Z'), { session: { rthOpen: '09:30', rthClose: '16:00' } }, true);
  assert.equal(new Date(nq.start).toISOString(), '2026-10-22T13:30:00.000Z');
  assert.equal(new Date(nq.end).toISOString(), '2026-10-22T20:00:00.000Z');
  const gc = sessionProfileRange(Date.parse('2026-10-22T02:00:00Z'), { root: 'GC', session: { rthOpen: '08:20', rthClose: '13:30' } }, true);
  assert.equal(new Date(gc.start).toISOString(), '2026-10-22T12:20:00.000Z');
});

test('two charts share one full-session request and a bounded refresh cadence', async t => {
  let time = 5000;
  const requests = [];
  const store = new SessionProfiles({ now: () => time, fetchProfile: async args => {
    requests.push(args); return { rows: [[100, 10, 20]], total: 30, poc: 100, vah: 100, val: 100 };
  } });
  t.after(() => store.close());
  const spec = { symbol: 'NQZ6', start: 1000, end: 10000, mode: 'ETH', va: 70 };
  const a = store.subscribe(spec, () => {}), b = store.subscribe(spec, () => {});
  await a.refresh();
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0], { symbol: 'NQZ6', from: 1000, to: 4999, va: 0.7 });
  assert.equal(a.snapshot(), b.snapshot());
  assert.equal(a.snapshot().status, 'ready');
  time = 6000; await b.refresh(); assert.equal(requests.length, 1);
  time = 7001; await b.refresh(); assert.equal(requests.length, 2);
  a.release(); b.release();
  time = 9000; await a.refresh(); assert.equal(requests.length, 2);
});

test('resubscribing within throttle window resumes polling', async t => {
  const store = new SessionProfiles({ now: () => 5000, fetchProfile: async () => ({ rows: [], total: 0 }) });
  t.after(() => store.close());
  const spec = { symbol: 'NQ', start: 1000, end: 10000, mode: 'ETH', va: 70 };
  const first = store.subscribe(spec, () => {}); await first.refresh(); first.release();
  const second = store.subscribe(spec, () => {}); await second.refresh();
  assert.equal([...store.entries.values()][0].timer._destroyed, false);
});

test('failure preserves stale data, reconnect recovers and release ignores late responses', async t => {
  let fail = false;
  const store = new SessionProfiles({ now: () => 5000, fetchProfile: async () => {
    if (fail) throw new Error('offline'); return { rows: [[100, 1, 2]], total: 3 };
  } }); t.after(() => store.close());
  const spec = { symbol: 'NQ', start: 1000, end: 10000, mode: 'ETH', va: 70 };
  const handle = store.subscribe(spec, () => {}); await handle.refresh();
  fail = true; await handle.refresh(true);
  assert.equal(handle.snapshot().status, 'stale'); assert.equal(handle.snapshot().total, 3);
  store.setConnected(false); fail = false; store.setConnected(true); await handle.refresh();
  assert.equal(handle.snapshot().status, 'ready');
  let resolve; store.fetchProfile = () => new Promise(r => { resolve = r; });
  const pending = handle.refresh(true); await Promise.resolve(); handle.release();
  resolve({ rows: [[200, 5, 5]], total: 10 }); await pending;
  assert.equal(handle.snapshot().total, 3);
});
