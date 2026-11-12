import test from 'node:test';
import assert from 'node:assert/strict';
import { LvnLayer } from '../lvn-layer.js';

const NQ = { symbol: 'NQZ6', root: 'NQ', tick: .25 };

test('asks the server for the session of the right-most bar and keeps one request per session', async t => {
  const calls = [];
  const time = Date.parse('2026-10-26T02:00:00Z');
  const layer = new LvnLayer(() => {}, { now: () => Date.parse('2026-10-28T00:00:00Z'),
    fetchLvn: async args => { calls.push(args); return { zones: [{ lo: 1, hi: 2, from: time }], scans: 40 }; } });
  t.after(() => layer.close());
  layer.update({ ts: time, meta: NQ, tf: 300, on: true });
  await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(calls, [{ symbol: 'NQZ6', at: Date.parse('2026-10-25T22:00:00Z') }]);
  assert.equal(layer.status, 'ready'); assert.equal(layer.zones().length, 1); assert.equal(layer.label(), '1 today');
  layer.update({ ts: time + 60000, meta: NQ, tf: 60, on: true });
  assert.equal(calls.length, 1, 'same session, no new request');
});

test('off, daily charts and NSE symbols do not request zones', () => {
  let n = 0;
  const layer = new LvnLayer(() => {}, { fetchLvn: async () => { n++; return {}; } });
  layer.update({ ts: 1, meta: NQ, tf: 300, on: false }); assert.equal(layer.status, 'off');
  layer.update({ ts: 1, meta: NQ, tf: 86400, on: true }); assert.equal(layer.status, 'unsupported');
  layer.update({ ts: 1, meta: { symbol: 'NIFTY', provider: 'Dhan' }, tf: 300, on: true }); assert.equal(layer.status, 'cme-only');
  assert.equal(n, 0);
});

test('a failed refresh keeps the last zones as stale', async t => {
  let fail = false;
  const layer = new LvnLayer(() => {}, { now: () => 0, fetchLvn: async () => { if (fail) throw new Error('x'); return { zones: [{ lo: 1, hi: 2, from: 0 }], scans: 3 }; } });
  t.after(() => layer.close());
  layer.update({ ts: Date.parse('2026-10-26T02:00:00Z'), meta: NQ, tf: 300, on: true });
  await new Promise(r => setTimeout(r, 0));
  fail = true; await layer.poll();
  assert.equal(layer.status, 'stale'); assert.equal(layer.zones().length, 1);
});
