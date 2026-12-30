// Compact history in its own SQLite file (data/mbo.db), so the main database and its writer are untouched.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { KINDS } from './kinds.js';

// Fields kept per kind beyond the common columns, in stored order. Append only.
const EXTRA = {
  iceberg: ['status', 'refills', 'shown', 'hidden', 'active', 'oid'],
  sweep: ['pt2', 'prices', 'fills', 'agg'],
  order: ['pt2', 'vwapPt', 'fills', 'iceberg', 'ordinary', 'hidden', 'agg'],
  life: ['what', 'oid', 'left', 'age'],
  reset: ['reason'],
  large: ['left', 'traded', 'pulled', 'state', 'active', 'from', 'moves', 'path', 'since', 'oid'],
  strong: ['left', 'orders', 'oldest', 'usual', 'active', 'end'],
  stoprun: ['pt2', 'orders', 'old', 'share'],
};

export function encodeFlow({ b, a }) {
  const out = Buffer.alloc(4 + (b.length + a.length) * 12);
  let p = out.writeInt32LE(b.length, 0);
  for (const rows of [b, a]) for (const r of rows) { p = out.writeInt32LE(r[0], p); p = out.writeFloatLE(r[1], p); p = out.writeFloatLE(r[2], p); }
  return out;
}
export function decodeFlow(blob) {
  const buf = Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength), nb = buf.readInt32LE(0), n = (buf.length - 4) / 12;
  const b = [], a = [];
  for (let i = 0, p = 4; i < n; i++, p += 12) (i < nb ? b : a).push([buf.readInt32LE(p), buf.readFloatLE(p + 4), buf.readFloatLE(p + 8)]);
  return { b, a };
}

export class MboStore {
  constructor(file, { retentionMs, maxRows = 1_000_000 } = {}) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.retentionMs = retentionMs; this.maxRows = maxRows;
    const db = this.db = new DatabaseSync(file, { timeout: 2000 });
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-8000');
    db.exec(`
      CREATE TABLE IF NOT EXISTS events(
        sym TEXT NOT NULL, id TEXT NOT NULL, kind INTEGER NOT NULL, t INTEGER NOT NULL, t2 INTEGER NOT NULL,
        side INTEGER, pt INTEGER, size REAL, conf REAL, est INTEGER NOT NULL DEFAULT 0, x TEXT NOT NULL,
        PRIMARY KEY(sym, id)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS events_t2 ON events(sym, t2);
      CREATE TABLE IF NOT EXISTS flow(sym TEXT NOT NULL, t INTEGER NOT NULL, n REAL NOT NULL, est INTEGER NOT NULL DEFAULT 0, blob BLOB NOT NULL, PRIMARY KEY(sym, t)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT);`);
    // A segment is read again after a restart, sometimes from its middle: the fuller record of an event wins.
    this.putEvent = db.prepare(`INSERT INTO events(sym,id,kind,t,t2,side,pt,size,conf,est,x) VALUES(?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(sym,id) DO UPDATE SET t=min(t,excluded.t), t2=excluded.t2, pt=excluded.pt, size=excluded.size, conf=excluded.conf, x=excluded.x WHERE coalesce(excluded.size,0)>=coalesce(size,0)`);
    this.putFlow = db.prepare('INSERT INTO flow(sym,t,n,est,blob) VALUES(?,?,?,?,?) ON CONFLICT(sym,t) DO UPDATE SET n=excluded.n, est=excluded.est, blob=excluded.blob WHERE excluded.n>=n');
    this.queue = []; this.dropped = 0;
    this.last = { events: 0, flow: 0 };
  }

  event(sym, e) { this._queue(['e', sym, e]); }
  flow(sym, col, est) { this._queue(['f', sym, col, est]); }
  _queue(x) { if (this.queue.length >= 50000) { this.dropped++; return; } this.queue.push(x); }

  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); this.db.exec('COMMIT'); return r; } catch (e) { try { this.db.exec('ROLLBACK'); } catch { /* ended */ } throw e; }
  }

  /** Commit what is waiting together with the reader's position. On failure the queue is kept for the next try. */
  flush(kv = null) {
    const q = this.queue;
    if (!q.length && !kv) return 0;
    this.tx(() => {
      for (const [type, sym, v, est] of q) {
        if (type === 'e') {
          this.putEvent.run(sym, v.id, KINDS.indexOf(v.k), v.t, v.t2 ?? v.t, v.side ?? null, v.pt ?? null, v.size ?? null, v.conf ?? null, v.estimate ? 1 : 0,
            JSON.stringify(EXTRA[v.k].map((f) => v[f] ?? null)));
        } else {
          let n = 0;
          for (const rows of [v.b, v.a]) for (const r of rows) n += r[1] + r[2];
          this.putFlow.run(sym, v.t, n, est ? 1 : 0, encodeFlow(v));
        }
      }
      for (const k in kv || {}) this.db.prepare('INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, JSON.stringify(kv[k]));
    });
    this.queue = [];
    return q.length;
  }

  kv(k) { const r = this.db.prepare('SELECT v FROM kv WHERE k=?').get(k); try { return r ? JSON.parse(r.v) : null; } catch { return null; } }

  /** Newest `limit` events touching [from, to], returned oldest first. */
  events({ sym, from, to, kinds = KINDS, limit = 1000, minConf = 0, minSize = 0 }) {
    const ks = kinds.map((k) => KINDS.indexOf(k)).filter((i) => i >= 0);
    if (!ks.length) return { events: [], truncated: false };
    const rows = this.db.prepare(`SELECT id,kind,t,t2,side,pt,size,conf,est,x FROM events WHERE sym=? AND t2>=? AND t<=? AND kind IN (${ks.map(() => '?').join(',')})
      AND (conf IS NULL OR conf>=?) AND (size IS NULL OR size>=?) ORDER BY t2 DESC LIMIT ?`).all(sym, from, to, ...ks, minConf, minSize, limit + 1);
    const truncated = rows.length > limit;
    if (truncated) rows.pop();
    return { truncated, events: rows.reverse().map((r) => {
      const k = KINDS[r.kind], e = { k, id: r.id, t: r.t, t2: r.t2 };
      for (const f of ['side', 'pt', 'size', 'conf']) if (r[f] !== null) e[f] = r[f];
      const x = JSON.parse(r.x);
      EXTRA[k].forEach((f, i) => { e[f] = x[i] ?? null; });
      if (r.est) e.estimate = true;
      return e;
    }) };
  }

  /** Saved pulling/stacking columns, joined to `resMs`; prices clipped to [lo, hi]. */
  flowHistory({ sym, from, to, resMs, lo = -Infinity, hi = Infinity, limit = 2000 }) {
    const rows = this.db.prepare('SELECT t,blob FROM flow WHERE sym=? AND t>=? AND t<=? ORDER BY t DESC LIMIT ?').all(sym, Math.floor(from / resMs) * resMs, to, 20000).reverse();
    const cols = [];
    let cur = null;
    for (const r of rows) {
      const t = Math.floor(r.t / resMs) * resMs, v = decodeFlow(r.blob);
      if (!cur || cur.t !== t) cols.push(cur = { t, b: new Map(), a: new Map() });
      for (const k of ['b', 'a']) for (const [pt, add, pull] of v[k]) {
        if (pt < lo || pt > hi) continue;
        const x = cur[k].get(pt); if (x) { x[1] += add; x[2] += pull; } else cur[k].set(pt, [pt, add, pull]);
      }
    }
    return cols.slice(-limit).map((c) => ({ t: c.t, b: [...c.b.values()].sort((x, y) => y[0] - x[0]), a: [...c.a.values()].sort((x, y) => x[0] - y[0]) }));
  }

  /** Delete one small batch of rows past the age or row limit. Returns the number deleted. */
  retain(now = Date.now(), batch = 5000) {
    const cut = now - this.retentionMs;
    let n = 0;
    for (const { sym } of this.db.prepare('SELECT DISTINCT sym FROM events').all()) {
      const over = this.db.prepare('SELECT t2 FROM events WHERE sym=? ORDER BY t2 DESC LIMIT 1 OFFSET ?').get(sym, this.maxRows);
      n += this.db.prepare('DELETE FROM events WHERE (sym,id) IN (SELECT sym,id FROM events WHERE sym=? AND t2<? LIMIT ?)').run(sym, Math.max(cut, over ? over.t2 + 1 : 0), batch).changes;
    }
    for (const { sym } of this.db.prepare('SELECT DISTINCT sym FROM flow').all()) {
      n += this.db.prepare('DELETE FROM flow WHERE (sym,t) IN (SELECT sym,t FROM flow WHERE sym=? AND t<? LIMIT ?)').run(sym, cut, batch).changes;
    }
    return n;
  }

  close() { this.db.close(); }
}
