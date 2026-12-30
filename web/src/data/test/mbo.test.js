import test from 'node:test';
import assert from 'node:assert/strict';
import { createMboClient, fakeMboSource, loadEvents } from '../mbo.js';

const row = (id, t, size = 12) => ({ id, k: 'order', t, t2: t + 2, size });
const frame = events => ({ ch: 'mbo', symbol: 'GCZ6', events });
const page = (...events) => ({ mode: 'exact', events });

test('HTTP parameters and busy status', async t => {
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const query = new URL(url, 'http://localhost');
    assert.equal(query.pathname, '/api/mbo/events');
    assert.deepEqual(Object.fromEntries(query.searchParams), {
      symbol: 'GC', from: '10', to: '20', limit: '2000', kinds: 'iceberg,sweep,order',
    });
    assert.equal(opts.cache, 'no-store');
    return { ok: false, status: 503 };
  });
  await assert.rejects(loadEvents({ symbol: 'GC', from: 10, to: 20, limit: 2000 }), { status: 503 });
});

test('touching range, same-ID updates and newest two retained', async () => {
  const source = fakeMboSource('GC', [row('a', 8), row('b', 20), row('c', 21)]);
  const client = createMboClient({ symbol: 'GC', limit: 2, ...source });
  await client.setRange(10, 20);
  assert.deepEqual(client.snapshot().events, [row('a', 8), row('b', 20)]);
  source.emit({ events: [row('a', 9, 40), row('d', 15)] });
  assert.deepEqual(client.snapshot().events, [row('d', 15), row('b', 20)]);
  assert.equal(client.snapshot().truncated, true);
  source.emit({ events: [row('b', 21)] });
  assert.deepEqual(client.snapshot().events, [row('d', 15)]);
  client.close();
  source.emit({ events: [row('b', 10)] });
  assert.deepEqual(client.snapshot().events, []);
});

test('new range cancels old response and live revision wins over history', async () => {
  const loads = [];
  const client = createMboClient({ symbol: 'GC', contract: 'GCZ6',
    load: (r, signal) => new Promise(resolve => loads.push({ resolve, signal })) });
  const first = client.setRange(0, 20);
  const second = client.setRange(10, 30);
  assert.ok(loads[0].signal.aborted);
  client.apply(frame([row('a', 11, 45)]));
  client.apply({ ...frame([row('b', 20)]), symbol: 'NQ' });
  loads[1].resolve(page(row('a', 11)));
  await second;
  loads[0].resolve(page(row('b', 12)));
  await first;
  assert.deepEqual(client.snapshot().events, [row('a', 11, 45)]);
  client.close();
});

test('full reloads and unavailable frame clears without another request', async () => {
  let calls = 0;
  const client = createMboClient({ symbol: 'GCZ6', load: async () => page(row(++calls, 1)) });
  await client.setRange(0, 10);
  await client.apply({ ...frame([]), full: true, mode: 'exact' });
  assert.deepEqual(client.snapshot().events, [row(2, 1)]);
  client.apply({ ...frame([]), mode: 'unavailable' });
  assert.equal(calls, 2);
  assert.deepEqual(client.snapshot().events, []);
  client.close();
});

test('503 retries retain live frames during backoff', async () => {
  let calls = 0;
  const done = Promise.withResolvers();
  const client = createMboClient({ symbol: 'GCZ6', retryMs: 1,
    onChange: s => { if (!s.loading) done.resolve(s); },
    load: async () => {
      if (++calls === 1) throw Object.assign(new Error('busy'), { status: 503 });
      return page(row(1, 2));
    } });
  await client.setRange(1, 5);
  client.apply(frame([row(1, 2, 70)]));
  assert.deepEqual((await done.promise).events, [row(1, 2, 70)]);
  client.close();
});

test('pending tombstone survives limit overflow and prevents stale resurrection', async () => {
  let resolveLoad;
  const client = createMboClient({ symbol: 'GC', contract: 'GCZ6', limit: 2,
    load: () => new Promise(resolve => { resolveLoad = resolve; }) });
  const loading = client.setRange(100, 200);
  client.apply(frame([row('a', 190)]));
  client.apply(frame([row('a', 50)])); // moved before range while reload is in flight
  client.apply(frame([row('b', 120), row('c', 130)]));
  resolveLoad(page(row('a', 190)));
  await loading;
  assert.deepEqual(client.snapshot().events, [row('b', 120), row('c', 130)]);
  assert.equal(client.snapshot().truncated, false);
  client.close();
});

test('pending overflow preserves truncated flag when reload reports false', async () => {
  let resolveLoad;
  const client = createMboClient({ symbol: 'GC', contract: 'GCZ6', limit: 2,
    load: () => new Promise(resolve => { resolveLoad = resolve; }) });
  const loading = client.setRange(100, 200);
  client.apply(frame([row('a', 110), row('b', 120), row('c', 130)]));
  resolveLoad({ mode: 'exact', events: [], truncated: false });
  await loading;
  assert.deepEqual(client.snapshot().events, [row('b', 120), row('c', 130)]);
  assert.equal(client.snapshot().truncated, true);
  client.close();
});
