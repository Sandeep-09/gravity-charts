import test from 'node:test';
import assert from 'node:assert/strict';
import { KronosClient } from '../src/kronos.js';

const BAR_MS = 60000;
const makeBars = (n, lastT = 1_700_000_000_000) =>
  Array.from({ length: n }, (_, i) => ({
    t: lastT - (n - 1 - i) * BAR_MS,
    o: 100, h: 101, l: 99, c: 100, v: 10, bv: 5, sv: 5, n: 3,
  }));

function fakeHistory(bars) {
  const calls = [];
  return {
    calls,
    run: async (op, args) => {
      calls.push({ op, args });
      return Buffer.from(JSON.stringify({ symbol: 'NQZ6', tick: 0.25, tf: args.tf, bars }));
    },
  };
}

function fakeFetch(response = { ok: true }) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (response.ok === false) {
      return { ok: false, status: response.status ?? 502, text: async () => 'upstream down' };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        model: 'Kronos-base', horizon: 30, inference_ms: 12, last_bar_t: 0,
        last_close: 100, band: { low: 99, high: 101 },
        summary: { pred_return_pct: 0.5 }, forecast: [{ t: 'x', close: 100.5 }],
      }),
    };
  };
  fn.calls = calls;
  return fn;
}

test('rejects a timeframe outside 300/3600 without touching history', async () => {
  const history = fakeHistory(makeBars(400));
  const fetchImpl = fakeFetch();
  const client = new KronosClient({ history, fetchImpl });
  await assert.rejects(() => client.forecast({ sym: 'NQ', tf: 60 }),
    (err) => err.status === 400);
  assert.equal(history.calls.length, 0);
  assert.equal(fetchImpl.calls.length, 0);
});

test('caches by symbol:tf:lastBarT so the same bar is not recomputed', async () => {
  const history = fakeHistory(makeBars(400));
  const fetchImpl = fakeFetch();
  const client = new KronosClient({ history, fetchImpl });
  const a = await client.forecast({ sym: 'NQ', tf: 300 });
  const b = await client.forecast({ sym: 'NQ', tf: 300 });
  assert.equal(fetchImpl.calls.length, 1);
  assert.deepEqual(a.forecast, b.forecast);
});

test('a new bar invalidates the cached forecast', async () => {
  const fetchImpl = fakeFetch();
  const t1 = 1_700_000_000_000;
  const first = new KronosClient({ history: fakeHistory(makeBars(400, t1)), fetchImpl });
  await first.forecast({ sym: 'NQ', tf: 300 });
  const second = new KronosClient({
    history: fakeHistory(makeBars(400, t1 + BAR_MS)), fetchImpl,
  });
  await second.forecast({ sym: 'NQ', tf: 300 });
  assert.equal(fetchImpl.calls.length, 2);
});

test('a different horizon is not served from another horizon entry', async () => {
  const fetchImpl = fakeFetch();
  const client = new KronosClient({ history: fakeHistory(makeBars(400)), fetchImpl });
  await client.forecast({ sym: 'NQ', tf: 300, horizon: 30 });
  await client.forecast({ sym: 'NQ', tf: 300, horizon: 10 });
  assert.equal(fetchImpl.calls.length, 2);
});

test('drops the forming bar so the model never sees a partial candle', async () => {
  const tf = 300;
  const lastT = Math.floor(Date.now() / (tf * 1000)) * tf * 1000;
  const fetchImpl = fakeFetch();
  const client = new KronosClient({ history: fakeHistory(makeBars(400, lastT)), fetchImpl });
  await client.forecast({ sym: 'NQ', tf, horizon: 10 });
  const posted = fetchImpl.calls[0].body.bars;
  assert.equal(posted.at(-1).t, lastT - BAR_MS);
});

test('dedupes two concurrent calls for the same bar into one upstream request', async () => {
  const history = fakeHistory(makeBars(400));
  const fetchImpl = fakeFetch();
  const client = new KronosClient({ history, fetchImpl });
  await Promise.all([
    client.forecast({ sym: 'NQ', tf: 300 }),
    client.forecast({ sym: 'NQ', tf: 300 }),
  ]);
  assert.equal(fetchImpl.calls.length, 1);
});

test('maps an upstream failure to status 503', async () => {
  const client = new KronosClient({
    history: fakeHistory(makeBars(400)),
    fetchImpl: fakeFetch({ ok: false, status: 502 }),
  });
  await assert.rejects(() => client.forecast({ sym: 'NQ', tf: 300 }),
    (err) => err.status === 503);
});

test('rejects when fewer than 64 bars are available', async () => {
  const client = new KronosClient({
    history: fakeHistory(makeBars(40)),
    fetchImpl: fakeFetch(),
  });
  await assert.rejects(() => client.forecast({ sym: 'NQ', tf: 300 }),
    (err) => err.status === 400 && /64/.test(err.message));
});
