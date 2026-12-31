import test from 'node:test';
import assert from 'node:assert/strict';
import { AlertBook, AlertEngine, connectAlertFeed, normalizeAlerts, cleanLevel, REPEAT_COOLDOWN_MS, MAX_ALERTS } from '../alerts.js';
import { Emitter } from '../../util.js';

const memory = (seed = {}) => ({ data: structuredClone(seed), get(k, d) { return k in this.data ? structuredClone(this.data[k]) : d; }, set(k, v) { this.data[k] = structuredClone(v); return true; } });
function setup(storage = memory()) {
  const clock = { t: 1_000_000 }, now = () => clock.t, fired = [];
  const book = new AlertBook({ storage, now });
  const engine = new AlertEngine({ items: () => book.data.items, now, onFire: e => { if (book.record(e)) fired.push(e); } });
  book.on('change', () => engine.sync());
  let ts = 0;
  const tick = (...prices) => engine.ticks('NQ', prices.map(p => [++ts, p]));
  return { clock, book, engine, fired, tick, storage };
}
const dirs = s => s.fired.map(e => e.dir);

test('above, below and either way trigger only on their own direction', () => {
  for (const [op, expected] of [['above', [1]], ['below', [-1]], ['cross', [1]]]) {
    const s = setup(); s.book.add({ root: 'NQ', level: 100, op });
    s.tick(99); s.tick(101); s.tick(99);
    assert.deepEqual(dirs(s), expected, op);
  }
});
test('a crossing inside one batch of trades is found', () => {
  const s = setup(); s.book.add({ root: 'NQ', level: 100, op: 'above' });
  s.tick(99); s.tick(99.5, 101, 98);
  assert.equal(s.fired.length, 1); assert.equal(s.fired[0].price, 101);
});
test('reaching the level counts once; leaving it or starting on it does not', () => {
  const s = setup(); s.book.add({ root: 'NQ', level: 100, repeat: true });
  s.tick(99); s.tick(100); assert.deepEqual(dirs(s), [1]);
  s.clock.t += REPEAT_COOLDOWN_MS; s.tick(100, 101); s.tick(100.5); assert.deepEqual(dirs(s), [1]);
  const on = setup(); on.book.add({ root: 'NQ', level: 100 });
  on.tick(100); on.tick(101); assert.equal(on.fired.length, 0);
  on.tick(99); assert.deepEqual(dirs(on), [-1]);
});
test('once finishes; repeating triggers again after the cooldown only', () => {
  const once = setup(); const a = once.book.add({ root: 'NQ', level: 100 });
  once.tick(99); once.tick(101); once.clock.t += REPEAT_COOLDOWN_MS; once.tick(99, 101);
  assert.equal(once.fired.length, 1); assert.equal(once.book.get(a.id).status, 'done');
  const rep = setup(); const b = rep.book.add({ root: 'NQ', level: 100, repeat: true });
  rep.tick(99); rep.tick(101, 99, 101); assert.equal(rep.fired.length, 1);
  rep.clock.t += REPEAT_COOLDOWN_MS; rep.tick(99); assert.equal(rep.fired.length, 2);
  assert.equal(rep.book.get(b.id).count, 2); assert.equal(rep.book.get(b.id).status, 'on');
});
test('the first batch, a reconnect and late old trades never trigger', () => {
  const s = setup(); s.book.add({ root: 'NQ', level: 100, repeat: true });
  s.tick(99, 101, 99); assert.equal(s.fired.length, 0);
  s.engine.reset(); assert.equal(s.engine.isLive('NQ'), false);
  s.tick(105); s.tick(106); assert.equal(s.fired.length, 0, 'crossed while disconnected');
  s.engine.ticks('NQ', [[1, 90]]); assert.equal(s.fired.length, 0, 'older than the last tick');
  s.tick(99); assert.equal(s.fired.length, 1);
});
test('a new alert is measured from the last live price; pausing and editing start afresh', () => {
  const s = setup(); s.tick(99);
  const a = s.book.add({ root: 'NQ', level: 100 });
  s.book.setActive(a.id, false); s.tick(101); assert.equal(s.fired.length, 0);
  s.book.setActive(a.id, true); s.tick(102); assert.equal(s.fired.length, 0);
  s.book.edit(a.id, { level: 103, op: 'above' }); s.tick(103.5); assert.equal(s.fired.length, 1);
  assert.equal(s.book.get(a.id).status, 'done');
  s.book.edit(a.id, { level: 103 }); s.tick(102); assert.equal(s.fired.length, 1, 'above does not trigger going down');
  s.tick(104); assert.equal(s.fired.length, 2);
});
test('other symbols are ignored', () => {
  const s = setup(); s.book.add({ root: 'GC', level: 100 }); s.tick(99); s.tick(101); assert.equal(s.fired.length, 0);
});

test('alerts persist, and the old bigAlerts switch is taken over once', () => {
  const storage = memory(), first = new AlertBook({ storage, legacyBig: true });
  assert.equal(first.data.big, true);
  first.add({ root: 'EQ:M&M', level: 3010.456, op: 'below', repeat: true }); first.setSound({ volume: 0.25, tone: 'bell', muted: true });
  first.setBig(false);
  const again = new AlertBook({ storage, legacyBig: true });
  assert.equal(again.data.big, false, 'the saved alerts win over the old switch');
  assert.deepEqual(again.data.sound, { muted: true, volume: 0.25, tone: 'bell' });
  const [a] = again.data.items; assert.deepEqual([a.root, a.level, a.op, a.repeat, a.status], ['EQ:M&M', 3010.46, 'below', true, 'on']);
});
test('damaged saved data is cleaned, not fatal', () => {
  const d = normalizeAlerts({ items: [null, { id: 'x' }, { id: 'a', root: 'NQ', level: 5, op: 'constructor', status: 'zzz' }], log: 'no', sound: { volume: 9, tone: 'toString' } }, true);
  assert.equal(d.big, true); assert.equal(d.items.length, 1); assert.equal(d.items[0].op, 'cross'); assert.equal(d.items[0].status, 'paused');
  assert.deepEqual(d.sound, { muted: false, volume: 1, tone: 'chime' }); assert.deepEqual(d.log, []);
  for (const v of ['', ' ', 'abc', 0, -1, NaN, null, Infinity]) assert.equal(cleanLevel(v), null);
});
test('two tabs share one list and save a trigger once', () => {
  const storage = memory(), a = new AlertBook({ storage }), b = new AlertBook({ storage });
  const x = a.add({ root: 'NQ', level: 100 }); b.add({ root: 'NQ', level: 200 });
  a.reload(); assert.equal(a.data.items.length, 2);
  const e = { key: x.id + ':1', kind: 'price', id: x.id, root: 'NQ', at: 5, price: 101, dir: 1, decimals: 2, level: 100 };
  assert.equal(a.record(e), true); assert.equal(b.record(e), false); assert.equal(b.record({ ...e, key: x.id + ':2' }), false);
  assert.equal(b.data.log.length, 1);
});
test('a full list is refused, big trades do not evict price triggers, storage failure keeps working', () => {
  const book = new AlertBook({ storage: memory() });
  for (let i = 0; i < MAX_ALERTS; i++) assert.ok(book.add({ root: 'NQ', level: i + 1 }));
  assert.equal(book.add({ root: 'NQ', level: 5 }), null);
  const id = book.data.items[0].id;
  book.record({ key: 'p', kind: 'price', id, root: 'NQ', at: 1, price: 1, dir: 1, level: 1 });
  for (let i = 0; i < 60; i++) book.record({ key: 'b' + i, kind: 'big', root: 'NQ', at: i, price: 1, dir: 1, size: 50 });
  assert.ok(book.data.log.some(e => e.key === 'p')); assert.equal(book.data.log.length, 16);
  let unsaved = 0; const broken = new AlertBook({ storage: { get: (k, d) => d, set: () => false } }); broken.on('unsaved', () => unsaved++);
  broken.add({ root: 'NQ', level: 1 }); broken.add({ root: 'NQ', level: 2 });
  assert.equal(broken.data.items.length, 2); assert.equal(unsaved, 0); assert.equal(broken.volatile, true);
});

function fakeHub() {
  const hub = new Emitter(); hub.feed = new Emitter(); hub.feed.subs = new Map(); hub.log = [];
  hub.meta = root => ({ root }); hub.byContract = c => ({ root: c === 'NQZ6' ? 'NQ' : c });
  hub.subscribe = r => { hub.log.push('+' + r); hub.feed.subs.set(r, 1); }; hub.unsubscribe = r => { hub.log.push('-' + r); hub.feed.subs.delete(r); };
  return hub;
}
test('futures alerts hold one subscription while armed; stock alerts never open one', () => {
  const s = setup(), hub = fakeHub(); connectAlertFeed({ hub, engine: s.engine, book: s.book });
  const a = s.book.add({ root: 'NQ', level: 100 }), b = s.book.add({ root: 'NQ', level: 110 }); s.book.add({ root: 'EQ:SBIN', level: 100 });
  assert.deepEqual(hub.log, ['+NQ']);
  s.book.remove(a.id); assert.deepEqual(hub.log, ['+NQ']);
  s.book.setActive(b.id, false); assert.deepEqual(hub.log, ['+NQ', '-NQ']);
});
test('stocks off the charts use live watchlist prices; full snapshots and feed drops only set the starting side', () => {
  const s = setup(), hub = fakeHub(); connectAlertFeed({ hub, engine: s.engine, book: s.book });
  s.book.add({ root: 'EQ:SBIN', level: 100, repeat: true });
  const watch = (ltp, full) => hub.feed.emit('watch', { full, rows: [{ id: 'EQ:SBIN', ltp }] });
  watch(99, true); watch(101, true); assert.equal(s.fired.length, 0);
  hub.feed.emit('state', 'down'); watch(98); assert.equal(s.fired.length, 0);
  hub.feed.emit('provider_reconnect', { provider: 'Dhan' }); watch(103); assert.equal(s.fired.length, 0);
  watch(null); watch(99); assert.deepEqual(dirs(s), [-1]);
  hub.feed.subs.set('EQ:SBIN', 1); s.clock.t += REPEAT_COOLDOWN_MS; watch(101); assert.equal(s.fired.length, 1, 'a charted stock uses its trades');
  hub.feed.emit('trades', { symbol: 'EQ:SBIN', data: [[5, 101, 10, 1]] }); assert.equal(s.fired.length, 2);
});
