import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AlertBook, AlertEngine, connectAlertFeed, normalizeAlerts, percentMoveOverBars, filterAlerts,
} from '../../alerts.js';
import { INDICATORS } from '../../../indicators/index.js';
import { Emitter } from '../../../util.js';

const memory = (seed = {}) => ({
  data: structuredClone(seed),
  get(k, d) { return k in this.data ? structuredClone(this.data[k]) : d; },
  set(k, v) { this.data[k] = structuredClone(v); return true; },
});

function setup({ storage = memory(), t0 = 1_700_000_000_000 } = {}) {
  const clock = { t: t0 }, now = () => clock.t, fired = [];
  const book = new AlertBook({ storage, now });
  const engine = new AlertEngine({
    items: () => book.data.items,
    now,
    registry: () => INDICATORS,
    onFire: e => { if (book.record(e)) fired.push(e); },
  });
  book.on('change', () => engine.sync());
  return { clock, book, engine, fired, storage };
}

function bar(i, c, { o = c, h = c + 1, l = c - 1, t0 = 1_700_000_000_000, tf = 60 } = {}) {
  return { t: t0 + i * tf * 1000, o, h, l, c, v: 100, bv: 60, sv: 40, n: 10 };
}

test('closed-bar price alert: never fires on forming bar, fires strictly once on close, never re-fires if bar mutates later', () => {
  const s = setup();
  const a = s.book.add({ kind: 'price', root: 'NQ', level: 100, op: 'above', check: 'close', tf: 60, repeat: true });

  // Initial snapshot: bar 0 closed at 99, bar 1 forming at 105 (above 100!)
  const b0 = bar(0, 99);
  const b1 = bar(1, 105, { h: 108, l: 98 });
  s.engine.bars('NQ', 60, [b0, b1]);
  assert.equal(s.fired.length, 0, 'forming bar must NOT trigger closed-bar alert');

  // Forming bar 1 moves even higher -> still forming -> MUST NOT fire
  b1.c = 112; b1.h = 115;
  s.engine.bars('NQ', 60, [b0, b1]);
  assert.equal(s.fired.length, 0, 'forming bar updates must never trigger');

  // Forming bar 1 pulls back and closes at 99.5 when bar 2 opens -> still below 100 -> no fire
  b1.c = 99.5;
  const b2 = bar(2, 101);
  s.engine.bars('NQ', 60, [b0, b1, b2]);
  assert.equal(s.fired.length, 0, 'bar 1 closed at 99.5 (below 100)');

  // Now bar 2 closes at 101.5 when bar 3 opens -> MUST fire ONCE!
  b2.c = 101.5;
  const b3 = bar(3, 102);
  s.engine.bars('NQ', 60, [b0, b1, b2, b3]);
  assert.equal(s.fired.length, 1);
  assert.equal(s.fired[0].check, 'close');
  assert.equal(s.fired[0].barT, b2.t);
  assert.equal(s.fired[0].price, 101.5);
  assert.equal(s.fired[0].dir, 1);

  // Subsequent ticks on bar 3 MUST NOT re-fire for bar 2
  b3.c = 103;
  s.engine.bars('NQ', 60, [b0, b1, b2, b3]);
  assert.equal(s.fired.length, 1);

  // Late trade mutates already-closed bar 1 (above 100) and bar 2 (below then above) -> MUST NEVER re-fire!
  b1.c = 120;
  b2.c = 95;
  s.engine.bars('NQ', 60, [b0, b1, b2, b3]);
  b2.c = 105;
  s.engine.bars('NQ', 60, [b0, b1, b2, b3]);
  assert.equal(s.fired.length, 1, 'mutating an earlier closed bar must never re-trigger');

  // Even a non-repeating closed-bar alert finishes after firing once
  const once = setup();
  const o = once.book.add({ kind: 'price', root: 'NQ', level: 100, op: 'above', check: 'close', tf: 60, repeat: false });
  once.engine.bars('NQ', 60, [bar(0, 99), bar(1, 102)]);
  once.engine.bars('NQ', 60, [bar(0, 99), bar(1, 102), bar(2, 103)]);
  assert.equal(once.fired.length, 1);
  assert.equal(once.book.get(o.id).status, 'done');
  assert.equal(once.book.get(o.id).lastClosedT, bar(1, 102).t);
  void a;
});

test('closed-bar indicator alert (SMA(3)) fires once on exact hand-worked crossover bar and never repaints', () => {
  const s = setup();
  // Closes: [10, 20, 30, 40, 50] -> SMA(3): [NaN, NaN, 20, 30, 40]
  // Alert: SMA(3) crosses above 25 on 1m bar close
  s.book.add({
    kind: 'indicator', root: 'NQ', tf: 60, op: 'above', check: 'close', repeat: true,
    lhs: { source: 'indicator', indId: 'sma', plotId: 'sma', inputs: { period: 3 } },
    rhs: { source: 'value', value: 25 },
  });

  // Bars 0,1,2 closed (SMA at bar 2 = 20 < 25), bar 3 forming at 90 (would push forming SMA to 46.7!)
  const series = [bar(0, 10), bar(1, 20), bar(2, 30), bar(3, 90)];
  s.engine.bars('NQ', 60, series);
  assert.equal(s.fired.length, 0, 'forming bar 3 must not fire closed-bar indicator alert');

  // Bar 3 finalizes at 40 when bar 4 opens at 1 (extreme low forming bar must NOT affect bar 3 SMA=30!)
  series[3].c = 40;
  series.push(bar(4, 1));
  s.engine.bars('NQ', 60, series);
  assert.equal(s.fired.length, 1);
  assert.equal(s.fired[0].value, 30);
  assert.equal(s.fired[0].level, 25);
  assert.equal(s.fired[0].barT, series[3].t);

  // Repeating updates on bar 4 or mutating bar 3 must never re-fire for bar 3
  series[3].c = 200;
  series[4].c = 100;
  s.engine.bars('NQ', 60, series);
  assert.equal(s.fired.length, 1);
});

test('percentMoveOverBars hand-worked math and touch vs bar-close alerts', () => {
  const bs = [bar(0, 100), bar(1, 101), bar(2, 100.5), bar(3, 102)];
  const mv = percentMoveOverBars(bs, 3, 3);
  assert.equal(mv.ref, 100);
  assert.equal(mv.cur, 102);
  assert.equal(mv.pct, 2);
  assert.equal(percentMoveOverBars(bs, 2, 3), null, 'not enough bars');
  assert.equal(percentMoveOverBars([bar(0, 0), bar(1, 10)], 1, 1), null, 'zero reference guarded');

  // Closed-bar 2% move over 3 bars
  const s = setup();
  s.book.add({ kind: 'pct', root: 'NQ', op: 'above', pct: 2, bars: 3, tf: 60, check: 'close' });
  const list = [bar(0, 100), bar(1, 100), bar(2, 100), bar(3, 101.99), bar(4, 105)];
  // Seed: closed bars 0..3 -> bar 3 is 1.99% (< 2%)
  s.engine.bars('NQ', 60, list);
  assert.equal(s.fired.length, 0);
  // Bar 4 closes at 102.0 (ref = bar 1 = 100 -> exact +2.0%) when bar 5 opens
  list[4].c = 102;
  list.push(bar(5, 102));
  s.engine.bars('NQ', 60, list);
  assert.equal(s.fired.length, 1);
  assert.equal(s.fired[0].value, 2);
  assert.equal(s.fired[0].dir, 1);

  // Touch mode: ref = bar[len - 1 - 2].c = bar[1].c = 200; -5% target = 190
  const st = setup();
  st.book.add({ kind: 'pct', root: 'NQ', op: 'below', pct: 5, bars: 2, tf: 60, check: 'touch' });
  st.engine.seedBars('NQ', 60, [bar(0, 200), bar(1, 200), bar(2, 198), bar(3, 195)]);
  st.engine.ticks('NQ', [[1, 195]]);
  st.engine.ticks('NQ', [[2, 190.5]]);
  assert.equal(st.fired.length, 0, '-4.75% has not reached -5%');
  st.engine.ticks('NQ', [[3, 190]]);
  assert.equal(st.fired.length, 1);
  assert.equal(st.fired[0].dir, -1);
  assert.equal(st.fired[0].value, -5);
  assert.equal(st.fired[0].level, 190);
});

test('drawing alerts: sloped trendline on touch and rectangle zone enter/exit on bar close', () => {
  // Sloped trendline: (t=1000, p=100) -> (t=2000, p=110) => at t=3000, p=120
  const s = setup();
  s.book.add({
    kind: 'drawing', root: 'NQ', op: 'above', check: 'touch',
    drawing: { id: 1, type: 'trend', name: 'Trend 1', pts: [{ t: 1000, p: 100 }, { t: 2000, p: 110 }], extend: true },
  });
  s.engine.ticks('NQ', [[2500, 110]]); // line at 2500 is 115 -> price 110 is below
  s.engine.ticks('NQ', [[3000, 119]]); // line at 3000 is 120 -> still below
  assert.equal(s.fired.length, 0);
  s.engine.ticks('NQ', [[3000, 120.5]]); // crosses above 120!
  assert.equal(s.fired.length, 1);
  assert.equal(s.fired[0].level, 120);
  assert.equal(s.fired[0].dir, 1);

  // Rectangle zone [100, 110] enter on bar close
  const sz = setup();
  const t0 = 1_700_000_000_000;
  sz.book.add({
    kind: 'drawing', root: 'NQ', op: 'enter', check: 'close', tf: 60,
    drawing: { id: 2, type: 'rect', name: 'Demand Zone', pts: [{ t: t0, p: 100 }, { t: t0 + 120000, p: 110 }], extend: true },
  });
  // Bar 0 closed at 95 (below zone), bar 1 forming at 105 (inside zone -> forming, no fire)
  sz.engine.bars('NQ', 60, [bar(0, 95, { t0 }), bar(1, 105, { t0 })]);
  assert.equal(sz.fired.length, 0);
  // Bar 1 closes at 105 when bar 2 opens -> enters zone from below (+1)!
  sz.engine.bars('NQ', 60, [bar(0, 95, { t0 }), bar(1, 105, { t0 }), bar(2, 106, { t0 })]);
  assert.equal(sz.fired.length, 1);
  assert.equal(sz.fired[0].dir, 1);
  assert.equal(sz.fired[0].level, 100);
});

test('expiry blocks triggers at/after expiresAt, expireDue marks expired, re-arming clears stale expiry', () => {
  const s = setup({ t0: 10000 });
  const a = s.book.add({ kind: 'price', root: 'NQ', level: 100, op: 'above', expiresAt: 15000 });
  assert.ok(a);
  assert.equal(s.book.add({ kind: 'price', root: 'NQ', level: 100, expiresAt: 9000 }), null, 'past expiry rejected');

  s.engine.ticks('NQ', [[1, 99]]);
  s.clock.t = 15000; // exact expiry instant
  s.engine.ticks('NQ', [[2, 105]]);
  assert.equal(s.fired.length, 0, 'expired alert must not trigger');

  assert.equal(s.book.expireDue(), 1);
  assert.equal(s.book.get(a.id).status, 'expired');
  assert.equal(s.book.expireDue(), 0);

  // Re-arming clears past expiry and works again
  s.book.setActive(a.id, true);
  assert.equal(s.book.get(a.id).status, 'on');
  assert.equal(s.book.get(a.id).expiresAt, null);
  s.clock.t = 16000;
  s.engine.ticks('NQ', [[3, 98]]);
  s.engine.ticks('NQ', [[4, 102]]);
  assert.equal(s.fired.length, 1);
});

test('pauseAll, resumeAll, bulk delete, search filter, line visibility and v1 migration', () => {
  // v1 saved payload migrates cleanly with sensible defaults
  const v1 = {
    version: 1, big: true, notify: false,
    sound: { muted: false, volume: 0.5, tone: 'ping' },
    items: [{ id: 'old-1', root: 'NQ', decimals: 2, level: 30000, op: 'above', repeat: false, status: 'on', createdAt: 10, lastAt: null, count: 0 }],
    log: [{ key: 'k1', kind: 'price', root: 'NQ', at: 20, price: 30001, dir: 1, decimals: 2, level: 30000 }],
  };
  const migrated = normalizeAlerts(v1);
  assert.equal(migrated.items.length, 1);
  assert.equal(migrated.items[0].kind, 'price');
  assert.equal(migrated.items[0].check, 'touch');
  assert.equal(migrated.items[0].showLine, true);
  assert.equal(migrated.items[0].expiresAt, null);
  assert.equal(migrated.showLines, true);

  const s = setup();
  const a1 = s.book.add({ root: 'NQ', level: 30000, op: 'above', note: 'Breakout level' });
  const a2 = s.book.add({ root: 'GC', level: 4100, op: 'below', note: 'Gold support' });
  const a3 = s.book.add({ kind: 'pct', root: 'NQ', pct: 1.5, bars: 5, tf: 300, op: 'cross' });

  // Search & filter
  assert.equal(filterAlerts(s.book.data.items, { query: 'gold' }).length, 1);
  assert.equal(filterAlerts(s.book.data.items, { query: 'breakout nq' }).length, 1);
  assert.equal(filterAlerts(s.book.data.items, { root: 'NQ' }).length, 2);
  assert.equal(filterAlerts(s.book.data.items, { kind: 'pct' }).length, 1);

  // Pause all / resume all
  assert.equal(s.book.pauseAll(), 3);
  assert.equal(s.book.armed.length, 0);
  assert.equal(filterAlerts(s.book.data.items, { status: 'paused' }).length, 3);
  assert.equal(s.book.resumeAll([a1.id, a2.id]), 2);
  assert.equal(s.book.armed.length, 2);

  // Line visibility per alert & global
  s.book.setLineVisible(a1.id, false);
  assert.equal(s.book.get(a1.id).showLine, false);
  s.book.setLinesVisible([a1.id, a2.id], true);
  assert.equal(s.book.get(a1.id).showLine, true);
  s.book.setShowLines(false);
  assert.equal(s.book.data.showLines, false);

  // Bulk delete
  assert.equal(s.book.removeMany([a1.id, a3.id]), 2);
  assert.deepEqual(s.book.data.items.map(x => x.id), [a2.id]);
});

test('connectAlertFeed acquires and releases Series for closed-bar and indicator alerts', () => {
  const s = setup();
  const seriesLog = [];
  const createdSeries = new Map();
  const hub = new Emitter();
  hub.feed = new Emitter(); hub.feed.subs = new Map();
  hub.meta = root => ({ root, tick: 0.25, decimals: 2 });
  hub.byContract = c => ({ root: c });
  hub.subscribe = r => hub.feed.subs.set(r, 1);
  hub.unsubscribe = r => hub.feed.subs.delete(r);
  hub.getSeries = (root, tf) => {
    const k = `${root}|${tf}`;
    seriesLog.push('+' + k);
    const ser = new Emitter();
    ser.bars = [bar(0, 99), bar(1, 99.5)];
    ser.ready = true;
    ser.release = () => seriesLog.push('-' + k);
    createdSeries.set(k, ser);
    return ser;
  };

  const stop = connectAlertFeed({ hub, engine: s.engine, book: s.book });
  const a = s.book.add({ kind: 'price', root: 'NQ', level: 100, op: 'above', check: 'close', tf: 300 });
  assert.deepEqual(seriesLog, ['+NQ|300']);

  // Emit bar close through the series
  const ser = createdSeries.get('NQ|300');
  ser.bars = [bar(0, 99, { tf: 300 }), bar(1, 102, { tf: 300 }), bar(2, 102.5, { tf: 300 })];
  ser.emit('update', true);
  assert.equal(s.fired.length, 1);
  assert.equal(s.book.get(a.id).status, 'done');
  assert.deepEqual(seriesLog, ['+NQ|300', '-NQ|300'], 'released once alert finished');
  stop();
});

test('touch indicator alert fires on forming bar crossing; reconnect never fires retroactively on closed bars', () => {
  // Touch indicator alert: SMA(3) crosses above 25 live on forming bar
  const s = setup();
  s.book.add({
    kind: 'indicator', root: 'NQ', tf: 60, op: 'above', check: 'touch', repeat: false,
    lhs: { source: 'indicator', indId: 'sma', plotId: 'sma', inputs: { period: 3 } },
    rhs: { source: 'value', value: 25 },
  });
  const list = [bar(0, 10), bar(1, 20), bar(2, 30)]; // SMA(3) = 20 < 25
  s.engine.seedBars('NQ', 60, list);
  assert.equal(s.fired.length, 0);
  // Forming bar 2 rises to 45 -> SMA(3) = (10 + 20 + 45) / 3 = 25 (touching from below => crosses up!)
  s.clock.t += 300;
  list[2].c = 45;
  s.engine.bars('NQ', 60, list);
  assert.equal(s.fired.length, 1);
  assert.equal(s.fired[0].value, 25);
  assert.equal(s.fired[0].check, 'touch');

  // Closed-bar alert across disconnect/reconnect and empty/1-bar data
  const r = setup();
  const a = r.book.add({ kind: 'price', root: 'NQ', level: 100, op: 'above', check: 'close', tf: 60, repeat: true });
  r.engine.bars('NQ', 60, []);
  r.engine.bars('NQ', 60, [bar(0, 105)]);
  assert.equal(r.fired.length, 0, 'empty and 1-bar data never trigger');
  // Seed bars 0..1 (bar 0 closed at 99)
  r.engine.bars('NQ', 60, [bar(0, 99), bar(1, 99.5)]);
  // Disconnect -> bars 1, 2, 3 close ABOVE 100 while offline!
  r.engine.reset();
  r.engine.seedBars('NQ', 60, [bar(0, 99), bar(1, 101), bar(2, 103), bar(3, 105), bar(4, 106)]);
  assert.equal(r.fired.length, 0, 'crossings during disconnect must not fire on reconnect');
  // Cross-tab dedupe for closed-bar alert
  const e = { key: `${a.id}:close:${bar(5, 107).t}`, kind: 'price', id: a.id, root: 'NQ', at: r.clock.t, barT: bar(5, 107).t, price: 107, dir: 1, decimals: 2, level: 100, check: 'close' };
  assert.equal(r.book.record(e), true);
  assert.equal(r.book.record({ ...e, key: `${a.id}:close:dup` }), false, 'same barT rejected even with different key');
});

test('updateDrawingGeometry syncs moved drawing anchors on linked drawing alerts', () => {
  const s = setup();
  const a = s.book.add({
    kind: 'drawing', root: 'NQ', op: 'above', check: 'touch',
    drawing: { id: 42, type: 'hline', name: 'Support', pts: [{ t: 1000, p: 100 }] },
  });
  const changed = s.book.updateDrawingGeometry(42, 'NQ', { type: 'hline', name: 'Moved Support', pts: [{ t: 1000, p: 120 }] });
  assert.equal(changed, 1);
  assert.equal(s.book.get(a.id).drawing.pts[0].p, 120);
  assert.equal(s.book.get(a.id).drawing.name, 'Moved Support');
});
