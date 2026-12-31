import test from 'node:test';
import assert from 'node:assert/strict';
import { LEVEL3, Level3Watch, level3Request, normalizeLevel3 } from '../alerts/level3.js';
import { AlertBook, normalizeAlerts } from '../alerts.js';
import { Level3Alerts } from '../../ui/level3-alerts.js';

import { createMboSource } from '../mbo-tools.js';
import { parseMboOptions } from '../../../../server/src/mbo/views.js';
import '../../../../server/src/mbo/alerts.js';
import { setTimeout as wait } from 'node:timers/promises';

const all = normalizeLevel3({ on: true, ...Object.fromEntries(['iceberg', 'sweep', 'large', 'strong', 'pull', 'absorb'].map(k => [k, { on: true, min: 100 }])) });
const tools = Object.fromEntries(['icebergs', 'sweeps', 'large', 'strong', 'alerts'].map(k => [k, { mode: 'exact', reason: 'x' }]));

test('off by default, bad saved values fall back, and only what is on is requested', () => {
  assert.equal(normalizeAlerts({}).level3.on, false);
  const s = normalizeLevel3({ on: 1, sweep: { on: 'yes', min: -4 }, large: { on: false, min: 25.6 } });
  assert.deepEqual([s.on, s.sweep, s.large], [false, { on: false, min: LEVEL3.sweep.min }, { on: false, min: 26 }]);
  assert.deepEqual(level3Request(s), { kinds: ['iceberg'], alerts: false });
});
test('one alert for each id and state; small, old and only possible ones are left out', () => {
  const w = new Level3Watch(1000), ice = { k: 'iceberg', id: 'i1', t: 900, t2: 1100, side: 1, pt: 40, status: 'likely', size: 120 };
  assert.deepEqual(w.events([ice], all).map(a => a.text), ['likely bid iceberg, 120 traded']);
  assert.equal(w.events([{ ...ice, size: 180 }], all).length, 0);
  assert.equal(w.events([{ ...ice, status: 'confirmed', size: 200 }], all).length, 1);
  assert.equal(w.events([{ ...ice, id: 'i2', size: 99 }, { ...ice, id: 'i3', t2: 999 }, { ...ice, id: 'i4', status: 'possible' }], all).length, 0);
  const big = { k: 'large', id: 'L', t: 1200, t2: 1200, side: -1, pt: 44, size: 150, state: 'resting' };
  assert.deepEqual([big, big, { ...big, state: 'pulled', t2: 1300 }].flatMap(e => w.events([e], all)).map(a => a.text), ['large ask order of 150 appeared', 'large ask order of 150 was pulled']);
  assert.equal(w.events([{ ...big, id: 'before', t: 10, t2: 1400 }], all).length, 0, 'it was resting before we started');
  const strong = { k: 'strong', id: 'S', t: 1200, t2: 1200, side: 1, pt: 30, size: 400, orders: 25, active: true };
  assert.equal(w.events([strong, { ...strong, active: false, end: 'unknown' }], all).length, 1, 'a gap is not news');
});
test('pulling, stacking and absorption wait for a whole window and do not repeat at once', () => {
  const w = new Level3Watch(), row = (over = {}) => ({ ready: true, t: 40000, since: 0, range: [100, 104], b: [[100, 50, 0, 0, 300, 0, 0, 10, 150, 0, 0]], a: [[104, 0, 0, 0, 300, 0, 0, 200, 0, 0, 0]], ...over });
  assert.equal(w.table(row({ since: 36000 }), all).length, 0);
  assert.deepEqual(w.table(row({ since: 20000 }), all).map(a => a.type), ['pull', 'stack'], '30 seconds are not whole yet');
  assert.deepEqual(w.table(row(), all).map(a => [a.type, a.dir]), [['absorb', 1]], 'the ask has nothing left resting');
  assert.equal(w.table(row({ t: 50000 }), all).length, 0);
  assert.equal(new Level3Watch().table(row({ range: [99, 104] }), all).filter(a => a.type === 'absorb').length, 0, 'the price traded through');
});
test('the watcher subscribes only while on, spaces messages and names what is missing', () => {
  let settings = normalizeLevel3({}), now = 5000; const sent = [], calls = [], frames = {};
  const source = { watch: (root, ask, fn) => { calls.push([root, ask]); frames[root] = fn; return () => calls.push(['stop', root]); } };
  const a = new Level3Alerts({ source: () => source, roots: () => ['NQ', 'NQ', 'NIFTY'], settings: () => settings, report: (r, x) => sent.push([r, x.type]), now: () => now });
  a.sync(); assert.equal(calls.length, 0);
  settings = all; a.sync(); a.sync(); assert.deepEqual(calls.map(c => c[0]), ['NQ', 'NIFTY']); assert.equal(calls[0][1].alerts, true);
  frames.NQ({ full: true, mode: 'exact', tools });
  frames.NIFTY({ full: true, mode: 'estimate', tools: { ...tools, strong: { mode: 'unavailable', reason: 'Needs individual orders' } } });
  assert.equal(a.reason('NIFTY', 'strong'), 'Needs individual orders'); assert.equal(a.reason('NQ', 'strong'), '');
  const sweep = id => ({ events: [{ k: 'sweep', id, t: now, t2: now, side: 1, pt: 1, pt2: 5, prices: 5, size: 500 }] });
  frames.NQ(sweep('a')); frames.NQ(sweep('b')); now += 3000; frames.NQ(sweep('c')); assert.deepEqual(sent, [['NQ', 'sweep'], ['NQ', 'sweep']]);
  settings = normalizeLevel3({}); a.sync(); assert.equal(calls.filter(c => c[0] === 'stop').length, 2); frames.NQ(sweep('d')); assert.equal(sent.length, 2);
});
test('the history keeps Level 3 alerts apart, so they cannot push price alerts out', () => {
  const data = new Map(), storage = { get: (k, d) => data.get(k) ?? d, set: (k, v) => { data.set(k, structuredClone(v)); return true; } };
  const book = new AlertBook({ storage });
  for (let i = 0; i < 60; i++) book.record({ key: 'l' + i, kind: 'level3', root: 'NQ', at: i + 1, price: 5, dir: 1, summary: 'x' });
  assert.equal(book.data.log.length, 40); assert.equal(book.record({ key: 'l59', kind: 'level3', root: 'NQ', at: 60, price: 5 }), false);
  book.setLevel3({ on: true }); assert.equal(book.data.level3.on, true); assert.equal(book.data.level3.iceberg.min, LEVEL3.iceberg.min);
});

test('real Level 3 subscriptions parse, route contract frames and retain history across reconnect', async t => {
  for (const settings of [all, normalizeLevel3({ on: true, large: { on: false } })]) {
    const sockets = [], sent = [], reports = [];
    let now = 1000;
    const source = createMboSource({
      retryMs: 0,
      fetcher: async () => ({ ok: true, json: () => ({ symbol: 'NQH7', mode: 'exact', tools }) }),
      socket() {
        const ws = { send: data => sent.push(JSON.parse(data)), close() {} };
        sockets.push(ws);
        return ws;
      },
    });
    const a = new Level3Alerts({ source: () => source, roots: () => ['NQ'], settings: () => settings,
      report: (_, event) => reports.push(event.type), now: () => now });
    t.after(() => a.close());
    a.sync();
    for (let i = 0; i < 2; i++) {
      await wait(0);
      const ws = sockets[i];
      ws.onopen();
      assert.equal(sent[i].symbol, 'NQ');
      const parsed = parseMboOptions(sent[i].mbo);
      assert.deepEqual(parsed.kinds, settings.large.on ? ['large', 'strong'] : []);
      assert.deepEqual(parsed.views.map(v => v.type), settings.pull.on ? ['alerts'] : []);
      const emit = data => ws.onmessage({ data: JSON.stringify({ ch: 'mbo', symbol: 'NQH7', ...data }) });
      emit({ full: true, mode: 'exact', tools });
      const events = [{ k: 'iceberg', id: 'one', t: 1001, status: 'confirmed', size: 110, side: 1 }];
      emit({ symbol: 'GCG7', events });
      assert.equal(reports.length, i);
      emit({ events });
      assert.deepEqual(reports, ['iceberg']);
      if (!i) { now += 4000; ws.onclose(); }
    }
    a.close();
  }
});

test('pulling and stacking share one three-second gap and ignore tables older than the watch', () => {
  let now = 100000, emit;
  const sent = [], source = { watch(root, options, fn) { emit = fn; return () => {}; } };
  const a = new Level3Alerts({ source: () => source, roots: () => ['NQ'], settings: () => all,
    report: (_, event) => sent.push(event.type), now: () => now });
  a.sync();
  const row = (t, pt, added, pulled) => emit({ view: 'alerts', data: { t, ready: true, since: 0,
    b: [[pt, 1, 0, 0, 0, 0, 0, added, pulled]] } });
  row(now - 1, 1, 0, 150);
  assert.deepEqual(sent, []);
  row(now, 1, 0, 150);
  now += 2999; row(now, 2, 150, 0);
  assert.deepEqual(sent, ['pull']);
  now++; row(now, 3, 150, 0);
  assert.deepEqual(sent, ['pull', 'stack']);
  a.close();
});

test('a late watcher gets shared capabilities and the server error reason', async () => {
  const caps = { symbol: 'NIFTY', mode: 'estimate', tools: { ...tools,
    strong: { mode: 'unavailable', reason: 'Needs individual orders' } } };
  const socket = { close() {} };
  const source = createMboSource({ fetcher: async () => ({ ok: true, json: () => caps }), socket: () => socket });
  const stop = source.watch('NIFTY', level3Request(all), () => {});
  await wait(0);
  const emit = frame => socket.onmessage({ data: JSON.stringify(frame) });
  emit({ ch: 'mbo', full: true, ...caps });
  const a = new Level3Alerts({ source: () => source, roots: () => ['NIFTY'], settings: () => all, report: assert.fail });
  a.sync();
  await wait(0);
  assert.equal(a.reason('NIFTY', 'strong'), 'Needs individual orders');
  emit({ ch: 'error', error: 'Too many views' });
  assert.equal(a.summary('NIFTY'), 'Too many views');
  a.close();
  stop();
});

test('a price-only index has a plain reason without a subscription', () => {
  const a = new Level3Alerts({ source: () => ({ watch: assert.fail }), roots: () => ['NIFTY_SPOT'],
    isIndex: root => root === 'NIFTY_SPOT', settings: () => all, report: assert.fail });
  a.sync();
  assert.match(a.summary('NIFTY_SPOT'), /no order book/i);
  assert.equal(a.reason('NIFTY_SPOT', 'large'), a.summary('NIFTY_SPOT'));
});
