import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, TradeWriter } from '../src/db.js';
import { tickOf } from '../src/config.js';
import { reclassifyDhan } from '../src/reclassify-dhan.js';

test('reclassification is previewed first, preserves CME and quantities, audits old sides and rebuilds footprints', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nifty-reclassification-'));
  const db = openDb({ file: path.join(dir, 'fixture.db') });
  try {
    const ts = Date.parse('2026-10-23T08:00:00Z');
    const writer = new TradeWriter(db, tickOf);
    writer.insert([
      ['NQZ6', ts, 29000, 5, -1, null, null, 'probe:nq', 1],
      ['GCZ6', ts, 4000, 6, 1, null, null, 'probe:gc', 1],
      ['NIFTYV6', ts, 22500, 1, 1, null, 'local:1', 'dhan:fixture', 1],
      ['NIFTYV6', ts + 1000, 22499, 2, 1, null, 'local:2', 'dhan:fixture', 2],
      ['NIFTYV6', ts + 2000, 22499, 3, 1, null, 'local:3', 'dhan:fixture', 3],
    ]);
    const original = db.prepare('SELECT * FROM trades WHERE sym IN (\'NQZ6\',\'GCZ6\') ORDER BY sym').all();
    const preview = reclassifyDhan(db);
    assert.equal(preview.changed, 2); assert.equal(preview.inspected, 3);
    assert.equal(db.prepare('SELECT side FROM trades WHERE session=? AND seq=2').get('dhan:fixture').side, 1);
    assert.equal(reclassifyDhan(db, { apply: true }).changed, 2);
    assert.deepEqual(db.prepare('SELECT * FROM trades WHERE sym IN (\'NQZ6\',\'GCZ6\') ORDER BY sym').all(), original);
    const bar = db.prepare('SELECT v,bv,sv FROM min WHERE sym=?').get('NIFTYV6');
    assert.equal(bar.v, 6); assert.equal(bar.bv, 1); assert.equal(bar.sv, 5);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM dhan_side_audit').get().n, 2);
    assert.equal(db.prepare('SELECT old_side FROM dhan_side_audit WHERE seq=2').get().old_side, 1);
    assert.equal(reclassifyDhan(db, { apply: true }).changed, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM dhan_side_audit').get().n, 2);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
