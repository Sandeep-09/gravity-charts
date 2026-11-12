import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, TradeWriter } from '../src/db.js';
import { Queries } from '../src/queries.js';

test('NQ: historical OHLCV fills missing minutes without inventing footprint or changing live bars', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gravity-cme-ohlcv-'));
  const db = openDb({ file: path.join(dir, 'test.db') });
  try {
    const sym = 'NQZ6';
    const gap = Date.parse('2026-10-25T18:00:00-04:00');
    const live = Date.parse('2026-10-25T20:31:00-04:00');
    db.prepare('INSERT INTO broker_min(sym,t,o,h,l,c,v,oi) VALUES(?,?,?,?,?,?,?,?)')
      .run(sym, gap, 29200, 29250, 29180, 29220, 1500, null);
    new TradeWriter(db, () => 0.25).insert([[sym, live + 1000, 29300, 4, 1, null, 'oid', 'sess', 1]]);
    const bars = new Queries(db, () => 0.25).bars({
      sym, tf: 60, from: gap, to: live + 60000, limit: 10, fp: true,
    });
    assert.equal(bars.length, 2);
    assert.equal(bars[0].t, gap);
    assert.equal(bars[0].o, 29200);
    assert.equal(bars[0].c, 29220);
    assert.equal(bars[0].v, 1500);
    assert.equal(bars[0].n, 0);
    assert.equal(bars[0].bv, 0);
    assert.deepEqual(bars[0].fp, []);
    assert.equal(bars[0].flowCoverage, 'unavailable');
    assert.equal(bars[1].t, live);
    assert.equal(bars[1].o, 29300);
    assert.equal(bars[1].c, 29300);
    assert.equal(bars[1].v, 4);
    assert.equal(bars[1].bv, 4);
    assert.equal(bars[1].flowCoverage, undefined);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
