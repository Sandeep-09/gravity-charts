// Backfill shares the ingest worker's SQLite writer instead of opening a second writer.
import { TradeWriter, HeatWriter, kvSet, tx } from './db.js';
import { tickOf } from './config.js';
import { encodeMinute } from './heat.js';

export const TRADE_BATCH = 250;
export const HEAT_BATCH = 30;

export class BackgroundWriter {
  constructor(db, { trades = new TradeWriter(db, tickOf), heat = new HeatWriter(db) } = {}) {
    Object.assign(this, { db, trades, heat });
    this.markDone = db.prepare('INSERT INTO files(path,kind,done,t) VALUES(?,?,1,?) ON CONFLICT(path) DO UPDATE SET done=1, t=excluded.t');
    this.retention = [
      db.prepare('DELETE FROM trades WHERE rowid IN (SELECT rowid FROM trades WHERE sym=? AND ts<? LIMIT 250)'),
      ...['sec', 'min', 'heat', 'broker_min'].map((table) => {
        const time = table === 'heat' ? 'm' : 't';
        return db.prepare(`DELETE FROM ${table} WHERE (sym,${time}) IN (SELECT sym,${time} FROM ${table} WHERE sym=? AND ${time}<? LIMIT 250)`);
      }),
    ];
  }

  apply(op, args) {
    switch (op) {
      case 'trades':
        if (args.rows.length > TRADE_BATCH) throw new Error('backfill trade batch too large');
        return this.trades.insert(args.rows).length;
      case 'heat':
        if (args.cols.length > HEAT_BATCH) throw new Error('backfill heat batch too large');
        this.heat.write(args.sym, args.cols, false);
        return args.cols.length;
      case 'heatBlob': {
        const blob = Buffer.from(args.blob, 'base64');
        if (blob.length > 512 * 1024) throw new Error('backfill heat blob too large');
        this.heat.writeBlob(args.sym, args.m, blob);
        return args.n;
      }
      case 'progress': kvSet(this.db, args.key, args.value); return true;
      case 'done': this.markDone.run(args.path, args.kind, Date.now()); return true;
      case 'retention':
        return tx(this.db, () => this.retention.reduce((n, stmt) => n + stmt.run(args.sym, args.cutoff).changes, 0));
      default: throw new Error(`unknown backfill write ${op}`);
    }
  }
}

export class BackgroundStore {
  constructor(transport = process, { timeoutMs = 30_000 } = {}) {
    Object.assign(this, { transport, timeoutMs });
    this.id = 0;
    this.pending = new Map();
    this.closed = false;
    this.onMessage = (m) => {
      if (m?.type !== 'storeResult') return;
      const job = this.pending.get(m.id);
      if (!job) return;
      this.pending.delete(m.id); clearTimeout(job.timer);
      if (m.error) job.reject(new Error(m.error)); else job.resolve(m.data);
    };
    this.onDisconnect = () => this.close();
    transport.on('message', this.onMessage);
    transport.on('disconnect', this.onDisconnect);
  }

  call(op, args) {
    if (this.closed) return Promise.reject(new Error('backfill writer disconnected'));
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      const fail = (e) => { clearTimeout(this.pending.get(id)?.timer); this.pending.delete(id); reject(e); };
      const timer = setTimeout(() => fail(new Error('backfill write acknowledgement timed out')), this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.transport.send({ type: 'storeRequest', id, op, args }, (e) => { if (e) fail(e); }); }
      catch (e) { fail(e); }
    });
  }

  async trades(rows) {
    let inserted = 0;
    for (let i = 0; i < rows.length; i += TRADE_BATCH) inserted += await this.call('trades', { rows: rows.slice(i, i + TRADE_BATCH) });
    return inserted;
  }

  async heat(sym, cols) {
    let written = 0;
    for (let i = 0; i < cols.length; i += HEAT_BATCH) written += await this.call('heat', { sym, cols: cols.slice(i, i + HEAT_BATCH) });
    return written;
  }

  /** Encode whole minutes here (in the budgeted backfill process) and send one compact blob per minute. */
  async heatBlobs(sym, cols) {
    const byMin = new Map();
    for (const c of cols) {
      const m = Math.floor(c.t / 60000) * 60000;
      let l = byMin.get(m);
      if (!l) byMin.set(m, (l = []));
      l.push(c);
    }
    let written = 0;
    for (const [m, list] of byMin) written += await this.call('heatBlob', { sym, m, n: list.length, blob: encodeMinute(list).toString('base64') });
    return written;
  }

  progress(key, value) { return this.call('progress', { key, value }); }
  done(path, kind) { return this.call('done', { path, kind }); }

  async retain(symbols, cutoff) {
    let total = 0;
    for (const sym of symbols) {
      for (;;) {
        const n = await this.call('retention', { sym, cutoff });
        total += n;
        if (!n) break;
      }
    }
    return total;
  }

  close() {
    this.closed = true;
    this.transport.removeListener('message', this.onMessage);
    this.transport.removeListener('disconnect', this.onDisconnect);
    for (const job of this.pending.values()) { clearTimeout(job.timer); job.reject(new Error('backfill writer disconnected')); }
    this.pending.clear();
  }
}
