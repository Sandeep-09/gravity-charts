import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionProfiles } from '../../data/session-profile.js';
import { SessionProfileLayer } from '../session-profile-layer.js';

test('the chart layer loads the full-session rows for Session VP once per session', async t => {
  const time = Date.parse('2026-10-22T15:00:00Z'), calls = [];
  const rows = [100,200,20,10,20,200,100].map((v,i) => [100+i, v, 0]);
  const store = new SessionProfiles({ now: () => time, fetchProfile: async args => { calls.push(args); return { rows, total: 650, poc: 101, vah: 105, val: 101 }; } });
  const layer = new SessionProfileLayer(store, () => {});
  t.after(() => { layer.close(); store.close(); });
  const args = { ts: time, meta: { symbol: 'NQZ6', tick: .25 }, tf: 60, svpOn: true,
    svpInputs: { va: 70, rthOnly: false } };
  layer.update(args); await layer.handle.refresh();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].from, Date.parse('2026-10-21T22:00:00Z'));
  assert.equal(layer.profile.rows, rows);
  layer.update({ ...args, tf: 300 });
  assert.equal(layer.profile.rows, rows);
  assert.equal(calls.length, 1);
  layer.update({ ...args, tf: 86400 });
  assert.equal(layer.status, 'unsupported');
  assert.equal(layer.handle, null);
});

test('detaching a chart clears its profile and ready status before changing symbols', async t => {
  const store = new SessionProfiles({ now: () => 5000, fetchProfile: async () => ({ rows: [], total: 0 }) });
  const layer = new SessionProfileLayer(store, () => {});
  t.after(() => { layer.close(); store.close(); });
  layer.update({ ts: 1000, meta: { symbol: 'NQZ6' }, tf: 60, svpOn: true });
  await layer.handle.refresh();
  assert.equal(layer.status, 'ready');
  layer.close();
  assert.equal(layer.profile, null);
  assert.equal(layer.status, 'off');
});
