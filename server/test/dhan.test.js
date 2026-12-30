import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDepth, parseQuotes, QuoteTracker, selectNiftyContract, IST_OFFSET } from '../src/dhan-protocol.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, TradeWriter } from '../src/db.js';
import { Queries } from '../src/queries.js';
import { sessionStart, bucketOf } from '../src/time.js';
import { sessionStart as webSession, barTime } from '../../web/src/util.js';
import { sessionProfileRange } from '../../web/src/data/session-profile.js';
import { cvdSeries, vwapSeries } from '../../web/src/indicators/orderflow.js';

function depth(code, rows) {
  const b = Buffer.alloc(12 + rows.length * 16);
  b.writeUInt16LE(b.length); b[2] = code; b.writeUInt32LE(48704, 4); b.writeUInt32LE(rows.length, 8);
  rows.forEach(([p, q, n], i) => { b.writeDoubleLE(p, 12 + i * 16); b.writeUInt32LE(q, 20 + i * 16); b.writeUInt32LE(n, 24 + i * 16); });
  return b;
}
test('Dhan: stacked bid/ask packets, filtering and malformed lengths', () => {
  const b = Buffer.concat([depth(41, [[22600.1, 130, 2]]), depth(51, [[22600.2, 65, 1]])]);
  assert.deepEqual(parseDepth(b, '48704'), [{ side: 'bid', rows: [{ price: 22600.1, quantity: 130, orders: 2 }] }, { side: 'ask', rows: [{ price: 22600.2, quantity: 65, orders: 1 }] }]);
  assert.deepEqual(parseDepth(b, '1'), []);
  assert.throws(() => parseDepth(b.subarray(0, b.length - 1), '48704'));
  const invalid = Buffer.from(b); invalid.writeUInt16LE(0); assert.throws(() => parseDepth(invalid, '48704'));
});
test('Dhan: full packet field offsets, unsigned quantities, stacked quotes', () => {
  const b = Buffer.alloc(162); b[0] = 8; b.writeUInt16LE(162, 1); b.writeUInt32LE(48704, 4);
  b.writeFloatLE(22600.2, 8); b.writeUInt16LE(65000, 12); b.writeUInt32LE(1792763228, 14);
  b.writeUInt32LE(4255875, 22); b.writeUInt32LE(13641420, 34); b.writeFloatLE(22800, 50);
  b.writeUInt32LE(130, 62); b.writeUInt32LE(195, 66); b.writeUInt16LE(2, 70); b.writeUInt16LE(3, 72);
  b.writeFloatLE(22600.1, 74); b.writeFloatLE(22600.2, 78);
  const q = parseQuotes(Buffer.concat([b, b]), '48704');
  assert.equal(q.length, 2); assert.equal(q[0].lastQty, 65000); assert.equal(q[0].oi, 13641420);
  assert.ok(Math.abs(q[0].bid - 22600.1) < .01);
  assert.ok(Math.abs(q[0].ask - 22600.2) < .01);
  assert.throws(() => parseQuotes(b.subarray(0, 100), '48704'));
});
test('Dhan: volume baseline, dedupe, lot conversion, side estimate and reconnect gaps', () => {
  const tracker = new QuoteTracker({ lotSize: 65, tick: .1 });
  const now = Date.parse('2026-10-23T08:00:00Z');
  const q = { rawTs: now + IST_OFFSET, price: 22600.2, volume: 650000, bid: 22600.1, ask: 22600.2 };
  assert.equal(tracker.push(q, now), null);
  assert.equal(tracker.push(q, now), null);
  assert.deepEqual(tracker.push({ ...q, volume: 650130 }, now).slice(0, 4), [now, 22600.2, 2, 1]);
  assert.equal(tracker.push({ ...q, rawTs: q.rawTs - 1000, volume: 650195 }, now), null);
  const down = tracker.push({ ...q, price: 22600.1, volume: 650195 }, now);
  assert.equal(down[2], 1); assert.equal(down[3], -1);
  tracker.reset(); assert.equal(tracker.push({ ...q, volume: 900000 }, now), null);
  assert.equal(tracker.push({ ...q, volume: 65 }, now), null); // reordered lower volume is ignored
  assert.equal(tracker.push({ ...q, rawTs: q.rawTs + 86400000, volume: 65 }, now + 86400000), null); // next exchange session resets volume
  assert.throws(() => tracker.push({ ...q, rawTs: now + 2 * IST_OFFSET }, now));
});
test('Dhan: resolve unexpired Nifty future, preserve actual tick/lot and rollover', () => {
  const csv = 'SEM_EXM_EXCH_ID,SEM_SEGMENT,SEM_SMST_SECURITY_ID,SEM_INSTRUMENT_NAME,SEM_TRADING_SYMBOL,SEM_LOT_UNITS,SEM_EXPIRY_DATE,SEM_TICK_SIZE\nNSE,D,48704,FUTIDX,NIFTY-Oct2026-FUT,65,2026-10-27 14:30:00,10\nNSE,D,61471,FUTIDX,NIFTY-Nov2026-FUT,65,2026-11-23 14:30:00,10\nNSE,D,12345,FUTIDX,BANKNIFTY-Oct2026-FUT,30,2026-10-27 14:30:00,5';
  const oct = selectNiftyContract(csv, Date.parse('2026-10-23T08:00:00Z'));
  assert.equal(oct.symbol, 'NIFTYV6'); assert.equal(oct.securityId, '48704'); assert.equal(oct.lotSize, 65); assert.equal(oct.tick, .1);
  assert.equal(selectNiftyContract(csv, Date.parse('2026-10-27T10:01:00Z')).symbol, 'NIFTYX6');
});

test('Nifty: REST/live/chart buckets align at 09:15 IST, including hourly and daily bars', () => {
  const t = Date.parse('2026-10-23T10:22:00+05:30'), open = Date.parse('2026-10-23T09:15:00+05:30');
  assert.equal(sessionStart(t, 'NIFTYV6'), open); assert.equal(webSession(t, 'NIFTY'), open);
  for (const tf of [1, 60, 300, 3600, 7200, 86400]) assert.equal(bucketOf(t, tf, 'NIFTYV6'), barTime(t, tf, 'NIFTY'));
  assert.equal(bucketOf(t, 3600, 'NIFTYV6'), Date.parse('2026-10-23T10:15:00+05:30'));
  const range = sessionProfileRange(t, { root: 'NIFTY' });
  assert.equal(range.start, open); assert.equal(range.end, Date.parse('2026-10-23T15:40:00+05:30')); // F&O hours from 3 Aug 2026
  assert.equal(sessionStart(open - 1, 'NIFTYV6'), open - 86400000);
});
test('Nifty: historical OHLCV does not invent footprint, live volume or delta', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gravity-nifty-test-'));
  const db = openDb({ file: path.join(dir, 'test.db') });
  try {
    const sym = 'NIFTYV6', start = Date.parse('2026-10-23T09:15:00+05:30');
    const insert = db.prepare('INSERT INTO broker_min(sym,t,o,h,l,c,v,oi) VALUES(?,?,?,?,?,?,?,?)');
    insert.run(sym, start, 22000, 22010, 21990, 22005, 100, 1000000);
    insert.run(sym, start + 60000, 22005, 22020, 22000, 22015, 50, 1000000);
    new TradeWriter(db, () => .1).insert([[sym, start + 61000, 22010, 2, 1, null, 'local:1', 'dhan:test', 1]]);
    const q = new Queries(db, () => .1);
    const bars = q.bars({ sym, tf: 60, from: start, to: start + 120000, limit: 10, fp: true });
    assert.equal(bars.length, 2); assert.equal(bars[0].flowCoverage, 'unavailable');
    assert.equal(bars[0].v, 100); assert.deepEqual(bars[0].fp, []); assert.equal(bars[0].bv, 0);
    assert.equal(bars[1].v, 50); assert.equal(bars[1].bv, 2); assert.equal(bars[1].flowCoverage, 'partial');
    assert.equal(bars[1].o, 22005); assert.equal(bars[1].c, 22015);
    assert.equal(q.profile({ sym, from: start, to: start + 120000, va: .7 }).total, 2);
    const series = cvdSeries(bars, 'session', sym);
    assert.ok(Number.isNaN(series.close[0])); assert.equal(series.close[1], 2);
    const vwap = vwapSeries(bars, [22000, 22010], 'session', sym);
    assert.ok(Math.abs(vwap.vwap[1] - (22000 * 100 + 22010 * 50) / 150) < 1e-8);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
