// SQLite storage (node:sqlite, WAL). The ingest worker owns writes; history and
// backfill use separate read-only connections.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CONFIG } from './config.js';
import { mergeMinute, decodeMinuteRaw, rawToCol } from './heat.js';

export const DB_FILE = () => path.join(CONFIG.dataDir, 'gravity.db');

export function openDb({ file = DB_FILE(), readOnly = false, busyTimeoutMs = 10000 } = {}) {
  if (!readOnly) fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file, { timeout: busyTimeoutMs, readOnly });
  if (!readOnly) {
    db.exec('PRAGMA journal_mode=WAL');
    db.exec('PRAGMA synchronous=NORMAL');
  }
  db.exec(`PRAGMA busy_timeout=${Math.max(0, Math.floor(busyTimeoutMs))}`);
  db.exec('PRAGMA cache_size=-32000');
  if (!readOnly) initSchema(db);
  return db;
}

export function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS trades(
      sym TEXT NOT NULL, ts INTEGER NOT NULL, price REAL NOT NULL, size REAL NOT NULL, side INTEGER NOT NULL,
      agg TEXT, oid TEXT, session TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY(session, seq));
    CREATE INDEX IF NOT EXISTS trades_sym_ts ON trades(sym, ts);
    CREATE TABLE IF NOT EXISTS sec(
      sym TEXT NOT NULL, t INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v REAL, bv REAL, sv REAL, n INTEGER, fp BLOB,
      PRIMARY KEY(sym, t)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS min(
      sym TEXT NOT NULL, t INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v REAL, bv REAL, sv REAL, n INTEGER, fp BLOB,
      PRIMARY KEY(sym, t)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS heat(sym TEXT NOT NULL, m INTEGER NOT NULL, blob BLOB NOT NULL, PRIMARY KEY(sym, m)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT);
    CREATE TABLE IF NOT EXISTS broker_min(
      sym TEXT NOT NULL, t INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v REAL, oi REAL,
      PRIMARY KEY(sym,t)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY, kind TEXT, done INTEGER NOT NULL DEFAULT 0, t INTEGER);
  `);
}

export function kvGet(db, k, d = null) {
  const r = db.prepare('SELECT v FROM kv WHERE k=?').get(k);
  if (!r) return d;
  try { return JSON.parse(r.v); } catch { return d; }
}

export function kvSet(db, k, v) {
  db.prepare('INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, JSON.stringify(v));
}

/** Run fn inside BEGIN IMMEDIATE ... COMMIT. */
export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw e;
  }
}

// ---------- footprint blobs: Float64Array [pt, sellVol, buyVol, ...] sorted by pt ----------
export function packFp(map) {
  const keys = [...map.keys()].sort((a, b) => a - b);
  const f = new Float64Array(keys.length * 3);
  let i = 0;
  for (const k of keys) { const x = map.get(k); f[i++] = k; f[i++] = x[0]; f[i++] = x[1]; }
  return new Uint8Array(f.buffer);
}

export function unpackFpInto(blob, map) {
  if (!blob || !blob.byteLength) return;
  const f = new Float64Array(blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength));
  for (let i = 0; i + 2 < f.length; i += 3) {
    const x = map.get(f[i]);
    if (x) { x[0] += f[i + 1]; x[1] += f[i + 2]; } else map.set(f[i], [f[i + 1], f[i + 2]]);
  }
}

/**
 * Inserts trades (deduped on (session, seq)) and keeps the per-second and per-minute OHLCV+footprint
 * tables in step, recomputing only the seconds/minutes that received new trades.
 */
export class TradeWriter {
  constructor(db, tickOf) {
    this.db = db;
    this.tickOf = tickOf;
    this.ins = db.prepare('INSERT OR IGNORE INTO trades(sym,ts,price,size,side,agg,oid,session,seq) VALUES(?,?,?,?,?,?,?,?,?)');
    this.selTrades = db.prepare('SELECT ts, price, size, side FROM trades WHERE sym=? AND ts>=? AND ts<? ORDER BY ts, session, seq');
    this.selTrades.setReturnArrays(true);
    this.delSec = db.prepare('DELETE FROM sec WHERE sym=? AND t>=? AND t<?');
    this.insSec = db.prepare('INSERT OR REPLACE INTO sec(sym,t,o,h,l,c,v,bv,sv,n,fp) VALUES(?,?,?,?,?,?,?,?,?,?,?)');
    this.selSec = db.prepare('SELECT t,o,h,l,c,v,bv,sv,n,fp FROM sec WHERE sym=? AND t>=? AND t<? ORDER BY t');
    this.selSec.setReturnArrays(true);
    this.delMin = db.prepare('DELETE FROM min WHERE sym=? AND t>=? AND t<?');
    this.insMin = db.prepare('INSERT OR REPLACE INTO min(sym,t,o,h,l,c,v,bv,sv,n,fp) VALUES(?,?,?,?,?,?,?,?,?,?,?)');
  }

  /**
   * rows: [sym, ts, price, size, side, agg, oid, session, seq]. Returns the rows that were new.
   * Runs in its own transaction.
   */
  insert(rows) {
    if (!rows.length) return [];
    return tx(this.db, () => {
      const fresh = [];
      for (const r of rows) if (this.ins.run(r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8]).changes) fresh.push(r);
      if (fresh.length) this._recompute(fresh);
      return fresh;
    });
  }

  _recompute(fresh) {
    const bySym = new Map();
    for (const r of fresh) {
      let s = bySym.get(r[0]);
      if (!s) bySym.set(r[0], (s = new Set()));
      s.add(Math.floor(r[1] / 1000));
    }
    for (const [sym, secSet] of bySym) {
      const secs = [...secSet].sort((a, b) => a - b);
      // Cluster nearby seconds so one range query covers them.
      let a = secs[0], b = secs[0];
      const clusters = [];
      for (let i = 1; i < secs.length; i++) {
        if (secs[i] - b > 120) { clusters.push([a, b]); a = secs[i]; }
        b = secs[i];
      }
      clusters.push([a, b]);
      for (const [s0, s1] of clusters) this.rebuildRange(sym, s0 * 1000, (s1 + 1) * 1000);
    }
  }

  /** Rebuild sec rows in [from,to) from trades and the min rows overlapping that range from sec rows. */
  rebuildRange(sym, from, to) {
    const tick = this.tickOf(sym);
    this.delSec.run(sym, from, to);
    let cur = null;
    const flush = () => {
      if (cur) this.insSec.run(sym, cur.t, cur.o, cur.h, cur.l, cur.c, cur.v, cur.bv, cur.sv, cur.n, packFp(cur.fp));
    };
    for (const [ts, price, size, side] of this.selTrades.iterate(sym, from, to)) {
      const t = Math.floor(ts / 1000) * 1000;
      if (!cur || cur.t !== t) {
        flush();
        cur = { t, o: price, h: price, l: price, c: price, v: 0, bv: 0, sv: 0, n: 0, fp: new Map() };
      }
      if (price > cur.h) cur.h = price;
      if (price < cur.l) cur.l = price;
      cur.c = price;
      cur.v += size; cur.n++;
      const pt = Math.round(price / tick);
      let x = cur.fp.get(pt);
      if (!x) cur.fp.set(pt, (x = [0, 0]));
      if (side > 0) { cur.bv += size; x[1] += size; } else { cur.sv += size; x[0] += size; }
    }
    flush();
    const m0 = Math.floor(from / 60000) * 60000;
    const m1 = Math.ceil(to / 60000) * 60000;
    this.delMin.run(sym, m0, m1);
    let m = null;
    const flushM = () => {
      if (m) this.insMin.run(sym, m.t, m.o, m.h, m.l, m.c, m.v, m.bv, m.sv, m.n, packFp(m.fp));
    };
    for (const [t, o, h, l, c, v, bv, sv, n, fp] of this.selSec.iterate(sym, m0, m1)) {
      const mt = Math.floor(t / 60000) * 60000;
      if (!m || m.t !== mt) {
        flushM();
        m = { t: mt, o, h, l, c, v: 0, bv: 0, sv: 0, n: 0, fp: new Map() };
      }
      if (h > m.h) m.h = h;
      if (l < m.l) m.l = l;
      m.c = c; m.v += v; m.bv += bv; m.sv += sv; m.n += n;
      unpackFpInto(fp, m.fp);
    }
    flushM();
  }
}

/** Writes heat columns into per-minute blobs. overwrite: live data replaces, backfill keeps existing. */
export class HeatWriter {
  constructor(db) {
    this.db = db;
    this.sel = db.prepare('SELECT blob FROM heat WHERE sym=? AND m=?');
    this.put = db.prepare('INSERT OR REPLACE INTO heat(sym,m,blob) VALUES(?,?,?)');
  }

  /**
   * Backfill path: a minute blob encoded by the (budgeted) backfill process. Inserted as-is when the minute is
   * empty; otherwise merged keeping existing columns (live/earlier data wins).
   */
  writeBlob(sym, m, blob) {
    return tx(this.db, () => {
      const row = this.sel.get(sym, m);
      if (!row) { this.put.run(sym, m, blob); return true; }
      const merged = mergeMinute(row.blob, m, decodeMinuteRaw(blob, m).map(rawToCol), false);
      if (merged) this.put.run(sym, m, merged);
      return !!merged;
    });
  }

  /** cols: [{t, lo, hi, b, a}] for one symbol (any minutes). */
  write(sym, cols, overwrite) {
    if (!cols.length) return 0;
    const byMin = new Map();
    for (const c of cols) {
      const m = Math.floor(c.t / 60000) * 60000;
      let l = byMin.get(m);
      if (!l) byMin.set(m, (l = []));
      l.push(c);
    }
    let n = 0;
    tx(this.db, () => {
      for (const [m, list] of byMin) {
        const row = this.sel.get(sym, m);
        const blob = mergeMinute(row ? row.blob : null, m, list, overwrite);
        if (blob) { this.put.run(sym, m, blob); n++; }
      }
    });
    return n;
  }
}

/** Delete data older than the retention window, in small chunks. Returns rows deleted. */
export function applyRetention(db, cutoffMs) {
  let total = 0;
  const delTrades = db.prepare('DELETE FROM trades WHERE rowid IN (SELECT rowid FROM trades WHERE ts < ? LIMIT 20000)');
  for (;;) {
    const n = tx(db, () => delTrades.run(cutoffMs).changes);
    total += n;
    if (n < 20000) break;
  }
  // sec/min/heat are WITHOUT ROWID tables keyed by (sym, time); the per-run volume is small after the first run.
  for (const sql of ['DELETE FROM sec WHERE t < ?', 'DELETE FROM min WHERE t < ?', 'DELETE FROM heat WHERE m < ?']) {
    total += tx(db, () => db.prepare(sql).run(cutoffMs).changes);
  }
  return total;
}
