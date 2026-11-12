import { isDhan, meta } from './registry.js';
// Read-side queries for the HTTP API (history worker, its own read-only SQLite connection).
import { bucketOf } from './time.js';
import { unpackFpInto } from './db.js';
import { bigTrades, valueArea } from './analytics.js';
import { decodeMinuteRaw } from './heat.js';

const r6 = (x) => Math.round(x * 1e6) / 1e6;

export class Queries {
  constructor(db, tickOf) {
    this.db = db;
    this.tickOf = tickOf;
    const p = (sql) => { const s = db.prepare(sql); s.setReturnArrays(true); return s; };
    this.q = {
      secRange: p('SELECT t,o,h,l,c,v,bv,sv,n,fp FROM sec WHERE sym=? AND t>=? AND t<=? ORDER BY t'),
      minRange: p('SELECT t,o,h,l,c,v,bv,sv,n,fp FROM min WHERE sym=? AND t>=? AND t<=? ORDER BY t'),
      brokerRange: p('SELECT t,o,h,l,c,v,0,0,0,NULL FROM broker_min WHERE sym=? AND t>=? AND t<=? ORDER BY t'),
      firstBroker: p('SELECT MIN(t) FROM broker_min WHERE sym=?'),
      indexPriceTimes: p('SELECT ? + CAST((t-?)/? AS INTEGER)*? AS bucket, MAX(t) FROM sec WHERE sym=? AND t>=? AND t<? GROUP BY bucket'),
      secFp: p('SELECT fp FROM sec WHERE sym=? AND t>=? AND t<?'),
      minFp: p('SELECT fp FROM min WHERE sym=? AND t>=? AND t<?'),
      firstMin: p('SELECT MIN(t) FROM min WHERE sym=?'),
      tradesFwd: p('SELECT ts,price,size,side,agg,oid FROM trades WHERE sym=? AND ts>=? AND ts<=? ORDER BY ts, session, seq LIMIT ?'),
      tradesBack: p('SELECT ts,price,size,side,agg,oid FROM trades WHERE sym=? AND ts<=? ORDER BY ts DESC, session DESC, seq DESC LIMIT ?'),
      tradesRaw: p('SELECT ts,price,size,side FROM trades WHERE sym=? AND ts>=? AND ts<?'),
      tradesBig: p('SELECT ts,price,size,side,agg,session,seq FROM trades WHERE sym=? AND ts>=? AND ts<=? ORDER BY ts, session, seq'),
      last: p('SELECT ts, price FROM trades WHERE sym=? ORDER BY ts DESC LIMIT 1'),
      before: p('SELECT ts, price FROM trades WHERE sym=? AND ts<? ORDER BY ts DESC LIMIT 1'),
      day: p('SELECT COALESCE(SUM(v),0), COALESCE(SUM(n),0) FROM min WHERE sym=? AND t>=?'),
      heatLen: p('SELECT m, length(blob) FROM heat WHERE sym=? AND m>=? AND m<=? ORDER BY m'),
      heatBlob: p('SELECT blob FROM heat WHERE sym=? AND m=?'),
    };
    this.heatCache = new Map(); // key sym:m -> {len, cols}
    this.heatCacheMax = 240;
  }

  // ---------------- bars ----------------
  _rows(sym, tf, from, to) {
    const live = (tf < 60 ? this.q.secRange : this.q.minRange).all(sym, from, to);
    if (tf < 60) return live;
    const brokerRows = this.q.brokerRange.all(sym, from, to);
    if (!brokerRows.length) return live;
    const rows = new Map(brokerRows.map(r => [r[0], r]));
    for (const r of live) {
      const broker = rows.get(r[0]);
      // Broker candles supply full OHLCV; only recorded prints supply footprint/delta.
      rows.set(r[0], broker ? [...broker.slice(0, 6), ...r.slice(6)] : r);
    }
    return [...rows.values()].sort((a, b) => a[0] - b[0]);
  }

  static aggregate(rows, tf, wantFp, sym = '') {
    const bars = [];
    const priceOnly = meta(sym)?.kind === 'INDEX';
    let b = null, fpm = null;
    const close = () => {
      if (!b) return;
      if (wantFp) {
        const keys = [...fpm.keys()].sort((x, y) => x - y);
        b.fp = keys.map((k) => { const x = fpm.get(k); return [k, r6(x[0]), r6(x[1])]; });
      }
      b.v = r6(b.v); b.bv = r6(b.bv); b.sv = r6(b.sv);
      if (priceOnly) Object.assign(b, { v: null, bv: null, sv: null, volumeAvailable: false });
      if (b.n === 0) b.flowCoverage = 'unavailable';
      else if (isDhan(sym)) b.flowCoverage = Math.abs(b.v - b.bv - b.sv) > .001 ? 'partial' : 'estimated';
      bars.push(b);
    };
    for (const [t, o, h, l, c, v, bv, sv, n, fp] of rows) {
      const bt = bucketOf(t, tf, sym);
      if (!b || b.t !== bt) {
        close();
        b = { t: bt, o, h, l, c, v: 0, bv: 0, sv: 0, n: 0 };
        if (wantFp) fpm = new Map();
      }
      if (h > b.h) b.h = h;
      if (l < b.l) b.l = l;
      b.c = c; b.v += v; b.bv += bv; b.sv += sv; b.n += n;
      if (wantFp) unpackFpInto(fp, fpm);
    }
    close();
    return bars;
  }

  bars(args) {
    if (meta(args.sym)?.kind !== 'INDEX') return this._bars(args);
    // OHLC and its exact observed-price watermark must come from one WAL snapshot.
    // Reuse a caller's transaction when present.
    const ownTransaction=!this.db.isTransaction;
    if(ownTransaction)this.db.exec('BEGIN');
    try {
      const bars=this._bars(args);
      if(bars.length) {
        const start=bars[0].t,ms=args.tf*1000,end=Math.min(args.to+1,bars.at(-1).t+ms);
        const times=new Map(this.q.indexPriceTimes.all(start,start,ms,ms,args.sym,start,end));
        for(const bar of bars)bar.priceTs=times.get(bar.t)??null;
      }
      if(ownTransaction)this.db.exec('COMMIT');
      return bars;
    } catch(error) {if(ownTransaction)this.db.exec('ROLLBACK');throw error;}
  }

  _bars({ sym, tf, from, to, limit, fp }) {
    if (from != null) {
      const rows = this._rows(sym, tf, bucketOf(from, tf, sym), to);
      return Queries.aggregate(rows, tf, fp, sym).slice(0, limit);
    }
    const firstLive = this.q.firstMin.get(sym)[0], firstBroker = this.q.firstBroker.get(sym)[0];
    const first = firstLive == null ? firstBroker : firstBroker == null ? firstLive : Math.min(firstLive, firstBroker);
    if (first == null) return [];
    let span = Math.max(limit * tf * 1000 * 1.3, 3600e3);
    for (;;) {
      const start = bucketOf(Math.max(to - span, first - 86400e3), tf, sym);
      const bars = Queries.aggregate(this._rows(sym, tf, start, to), tf, fp, sym);
      if (bars.length >= limit || start <= first) return bars.slice(-limit);
      span *= 4;
    }
  }

  // ---------------- trades ----------------
  trades({ sym, from, to, limit }) {
    if (from != null) return this.q.tradesFwd.all(sym, from, to, limit);
    return this.q.tradesBack.all(sym, to, limit).reverse();
  }

  bigtrades({ sym, from, to, min }) {
    const rows = this.q.tradesBig.all(sym, from, to);
    // Recording order: sessions in time order, fills in seq order inside a session.
    const first = new Map();
    for (const r of rows) if (!first.has(r[5])) first.set(r[5], r[0]);
    rows.sort((a, b) => (a[5] === b[5] ? a[6] - b[6] : first.get(a[5]) - first.get(b[5])));
    return bigTrades(rows.map((r) => [r[0], r[1], r[2], r[3], r[4]]), min);
  }

  // ---------------- profile ----------------
  /** Exact volume-at-price over [from, to]: whole minutes from `min`, whole seconds from `sec`, edges from trades. */
  fpRange(sym, from, to) {
    const map = new Map();
    const toEx = to + 1;
    const tick = this.tickOf(sym);
    const raw = (a, b) => {
      if (b <= a) return;
      for (const [, price, size, side] of this.q.tradesRaw.iterate(sym, a, b)) {
        const pt = Math.round(price / tick);
        let x = map.get(pt);
        if (!x) map.set(pt, (x = [0, 0]));
        if (side > 0) x[1] += size; else x[0] += size;
      }
    };
    const blobs = (stmt, a, b) => {
      if (b <= a) return;
      for (const [fp] of stmt.iterate(sym, a, b)) unpackFpInto(fp, map);
    };
    const s0 = Math.ceil(from / 1000) * 1000, s1 = Math.floor(toEx / 1000) * 1000;
    if (s0 >= s1) { raw(from, toEx); return map; }
    raw(from, s0); raw(s1, toEx);
    const m0 = Math.ceil(s0 / 60000) * 60000, m1 = Math.floor(s1 / 60000) * 60000;
    if (m0 >= m1) { blobs(this.q.secFp, s0, s1); return map; }
    blobs(this.q.secFp, s0, m0); blobs(this.q.minFp, m0, m1); blobs(this.q.secFp, m1, s1);
    return map;
  }

  profile({ sym, from, to, va }) {
    const map = this.fpRange(sym, from, to);
    const rows = [...map.entries()].sort((a, b) => a[0] - b[0]).map(([pt, x]) => [pt, r6(x[0]), r6(x[1])]);
    const v = valueArea(rows, va);
    return { rows, poc: v.poc, vah: v.vah, val: v.val, total: r6(v.total) };
  }

  // ---------------- symbols ----------------
  lastTrade(sym) {
    const r = this.q.last.get(sym);
    return r ? { ts: r[0], price: r[1] } : null;
  }

  priceBefore(sym, ts) {
    const r = this.q.before.get(sym, ts);
    return r ? r[1] : null;
  }

  daySums(sym, from) {
    const [v, n] = this.q.day.get(sym, from);
    return { volume: r6(v), trades: n };
  }

  // ---------------- heatmap ----------------
  /** Stored base columns (raw form) with t in [from, to], ascending. */
  heatRaw(sym, from, to) {
    const out = [];
    const m0 = Math.floor(from / 60000) * 60000;
    for (const [m, len] of this.q.heatLen.iterate(sym, m0, to)) {
      const key = `${sym}:${m}`;
      let e = this.heatCache.get(key);
      if (!e || e.len !== len) {
        const row = this.q.heatBlob.get(sym, m);
        if (!row) continue;
        let cols;
        try { cols = decodeMinuteRaw(row[0], m); } catch { continue; }
        e = { len, cols };
        this.heatCache.set(key, e);
        if (this.heatCache.size > this.heatCacheMax) this.heatCache.delete(this.heatCache.keys().next().value);
      } else {
        this.heatCache.delete(key); this.heatCache.set(key, e); // LRU touch
      }
      for (const c of e.cols) if (c.t >= from && c.t <= to) out.push(c);
    }
    return out;
  }
}
