import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PaperStore } from '../../../../../server/src/paper/index.js';
import { PaperTrading } from '../service.js';
import { chartLines, hitLine, PaperOverlay } from '../overlay.js';
import { hubFeed } from '../feed.js';

const META = { symbol: 'NQZ6', tick: 0.25, pointValue: 20, decimals: 2, kind: 'FUT', currency: 'USD' };
function world() {
  const clock = { t: Date.UTC(2026, 10, 4, 15) }, now = () => clock.t, store = new PaperStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gravity-paper-')), 'p.json'), { now });
  const net = { down: false };
  const request = async ({ body } = {}) => {
    if (net.down) throw new Error('down');
    try { const out = JSON.stringify(body ? store.act(JSON.parse(body)) : store.view()); return { ok: true, status: 200, json: async () => JSON.parse(out) }; } catch (e) { return { ok: false, status: e.status || 500, json: async () => ({ error: e.message }) }; }
  };
  const tab = async (name, extra = {}) => {
    const subs = new Map(), notes = [];
    const feed = { meta: r => (r === 'NQ' ? META : null), watch: (r, h) => { subs.set(r, h); return () => subs.delete(r); } };
    const p = new PaperTrading({ feed, request, now, tab: name, notify: (k, d) => notes.push([k, d]), ...extra });
    await p.beat();
    return Object.assign(p, { subs, notes, print: price => subs.get('NQ')?.trade([{ ts: ++clock.t, price, size: 1, side: 1 }]) });
  };
  return { clock, store, net, tab };
}
const buy = { root: 'NQ', side: 'buy', type: 'market', qty: 1 };

test('one tab trades, the other only watches until it takes over', async () => {
  const w = world(), a = await w.tab('a'), b = await w.tab('b');
  assert.deepEqual([a.role, b.role], ['owner', 'viewer']);
  a.setActive('NQ', true); a.print(100);
  a.engine.setSettings({ confirm: false });
  assert.equal((await a.submit(buy)).ok, true); a.print(100); await a.flush();
  assert.match((await b.submit(buy)).reason, /Another tab/);
  await b.takeOver();
  assert.equal(b.role, 'owner'); assert.equal(b.engine.position('NQ').qty, 1);
  assert.ok(b.subs.has('NQ'), 'an open position keeps its prices');
  a.cancelAll(); a.changed(); await a.flush();
  assert.equal(a.role, 'viewer');
  for (const p of [a, b]) p.destroy();
});

test('the question before sending can stop an order', async () => {
  const w = world(), a = await w.tab('a', { confirm: async c => { assert.equal(c.estimate.price, 100); return false; } });
  a.setActive('NQ', true); a.print(100);
  assert.equal((await a.submit(buy)).dismissed, true); assert.equal(a.engine.working().length, 0);
  a.destroy();
});

test('a server outage pauses orders and keeps unsaved fills', async () => {
  const w = world(), a = await w.tab('a');
  a.setActive('NQ', true); a.print(100); a.engine.setSettings({ confirm: false });
  await a.submit(buy); a.print(101); w.net.down = true; await a.flush();
  assert.equal(a.role, 'offline'); assert.equal((await a.submit(buy)).ok, false);
  w.net.down = false; await a.beat(); await a.flush();
  assert.equal(a.role, 'owner'); assert.equal(w.store.state.positions.NQ.qty, 1);
  a.destroy();
});

test('agent proposals wait for the owner, or go in within limits, once', async () => {
  const w = world(), a = await w.tab('a');
  const order = { symbol: 'NQ', side: 'buy', type: 'market', qty: 1 };
  const p = w.store.propose({ agent: 'scout', order });
  await a.beat(); a.print(100);
  assert.equal(a.engine.working().length, 0);
  const [one, two] = await Promise.all([a.decide(p.id, true), a.decide(p.id, true)]);
  assert.deepEqual([one.ok, two.ok], [true, false]);
  assert.equal(a.engine.working()[0].agent, 'scout');
  a.setSettings({ agent: { mode: 'limits', maxQty: 1, maxPerDay: 2 } }); await a.flush();
  w.store.propose({ agent: 'scout', order }); w.store.propose({ agent: 'scout', order: { ...order, qty: 5 } });
  await a.beat(); await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(w.store.proposals.map(x => [x.status, x.decidedBy]), [['accepted', 'owner'], ['accepted', 'limits'], ['waiting', null]]);
  assert.equal(a.engine.state.orders.length, 2);
  a.destroy();
});

test('chart lines: drag moves the order once, the box cancels it', async () => {
  const w = world(), a = await w.tab('a');
  a.setActive('NQ', true); a.print(100); a.engine.setSettings({ confirm: false });
  await a.submit({ ...buy, type: 'limit', limit: 90 });
  const chart = { s: { root: 'NQ' }, plotW: 500, panes: [{ top: 0, h: 200 }], y: (p, v) => 200 - v, vAtY: (p, y) => 200 - y, invalidate() {} };
  const o = new PaperOverlay(a, () => {});
  assert.equal(chartLines(a.engine, 'NQ').length, 1);
  assert.equal(hitLine(chartLines(a.engine, 'NQ'), { x: 100, y: 150 }, o.view(chart)), null);
  assert.equal(o.onDown(chart, { x: 100, y: 110 }), true); o.onMove(chart, { x: 100, y: 111.9 }); o.onUp(chart);
  assert.equal(a.engine.working()[0].limit, 88);
  assert.equal(o.onDown(chart, { x: 490, y: 112 }), true); assert.equal(a.engine.working().length, 0);
  o.destroy(); a.destroy();
});

test('the hub feed turns ticks into prices and scaled volume into lots', () => {
  const handlers = {}, sym = { tick: 0.1, lastPrice: 1, on: (k, f) => { handlers[k] = f; return () => {}; } };
  const meta = { tick: 0.1, pointValue: 65, lotSize: 65, displayVolumeDivisor: 10, provider: 'X', bookType: 'MBP', session: { tz: 'Asia/Kolkata' } };
  const feed = hubFeed({ meta: () => meta, sym: () => sym, subscribe() {}, unsubscribe() {}, symbols: new Map() });
  let book, rows; feed.watch('NIFTY', { trade: r => { rows = r; }, book: b => { book = b; } });
  handlers.trades([[1, 25000, 13, -1]]); handlers.book({ ts: 2, bids: [[250000, 6.5, 1]], asks: [] });
  assert.deepEqual(rows, [{ ts: 1, price: 25000, size: 2, side: -1 }]); assert.deepEqual(book.bids, [[25000, 1]]);
  assert.deepEqual([feed.meta('NIFTY').currency, feed.meta('NIFTY').queue], ['INR', false]);
});
