// L3 order book rebuilt from DataProbe checkpoint + depth_diff events.
//
// The probe keys levels by index ("bid:0" = best bid, "ask:3" = 4th ask), not by price. An upsert
// replaces the whole level at that index; `deleted` removes keys. Rows with size 0 are placeholders
// in the SDK's level array and are kept as null. The price-keyed view (`levels`) walks the index
// array best-first and keeps the first row per price, dropping any row that breaks price ordering
// (a transient state after dropped callbacks; the next checkpoint fully resyncs).
//
// Probe 1.4+ writes `depth_pdiff` instead: the same levels keyed "bid@<price>" / "ask@<price>", so a new
// level no longer re-sends every deeper row. applyPriceDiff first compacts the index arrays (drops the
// null placeholders), then keeps each side sorted best-first by price with binary search inserts.

export class Book {
  constructor(tick) {
    this.tick = tick;
    this.inv = 1 / tick;
    this.bids = [];
    this.asks = [];
    this.known = false;
    this.ts = 0;          // received_at_ms of the last applied event
    this.version = 0;     // bumps on every change
    this.maxIdx = Infinity; // heat-only books keep just the first rows of each side
    this.priceMode = false; // true once a depth_pdiff compacted the rows (cleared by the next checkpoint)
  }

  _put(isBid, idx, row) {
    const rows = isBid ? this.bids : this.asks;
    if (!(idx >= 0) || idx > 100000 || idx >= this.maxIdx) return;
    if (idx >= rows.length) {
      if (row === null) return;
      for (let i = rows.length; i < idx; i++) rows.push(null);
      rows.push(row);
    } else {
      rows[idx] = row;
    }
  }

  /** Set row idx of one side from a JSON-parsed level {price, size, order_count_reported, orders}. */
  setLevel(isBid, idx, lv) {
    this._put(isBid, idx, lv && lv.size > 0 ? {
      pt: Math.round(lv.price * this.inv), size: lv.size,
      count: lv.order_count_reported ?? (lv.orders ? lv.orders.length : 0),
      orders: lv.orders || null, osrc: null, os: 0, oe: 0,
    } : null);
  }

  /** Set row idx from the fast scanner; the queue stays as bytes osrc[os, oe) until someone asks for it. */
  setFast(isBid, idx, price, size, count, osrc, os, oe) {
    this._put(isBid, idx, size > 0 ? {
      pt: Math.round(price * this.inv), size, count: count >= 0 ? count : 0,
      orders: null, osrc, os, oe,
    } : null);
  }

  deleteKey(key) {
    const c0 = key.charCodeAt(0);
    const rows = c0 === 98 ? this.bids : c0 === 97 ? this.asks : null;
    if (!rows) return;
    const idx = +key.slice(4);
    if (idx >= 0 && idx < rows.length) {
      rows[idx] = null;
      while (rows.length && rows[rows.length - 1] == null) rows.length--;
    }
  }

  _set(key, lv) {
    const c0 = key.charCodeAt(0);
    if (c0 !== 98 && c0 !== 97) return; // 'b' / 'a'
    if (lv === undefined) return this.deleteKey(key);
    this.setLevel(c0 === 98, +key.slice(4), lv); // "bid:N" and "ask:N" both have a 4-char prefix
  }

  clear() {
    this.bids = [];
    this.asks = [];
    this.priceMode = false;
  }

  touch(ms) {
    this.ts = ms || this.ts;
    this.version++;
  }

  /** Full resync from a checkpoint `data.book` object. */
  reset(book, ts) {
    this.clear();
    if (book && typeof book === 'object') for (const k in book) this._set(k, book[k]);
    this.known = true;
    this.touch(ts);
  }

  /** Apply a depth_diff `data` object ({upsert, deleted}). */
  applyDiff(data, ts) {
    if (!data) return;
    const up = data.upsert;
    if (up && typeof up === 'object') for (const k in up) this._set(k, up[k]);
    const del = data.deleted;
    if (Array.isArray(del)) for (const k of del) if (typeof k === 'string') this.deleteKey(k);
    this.touch(ts);
  }

  /** Apply a depth_pdiff `data` object ({upsert, deleted}) keyed "bid@price" / "ask@price". */
  applyPriceDiff(data, ts) {
    if (!data) return;
    if (!this.priceMode) {
      this.bids = this.levels('bid');
      this.asks = this.levels('ask');
      this.priceMode = true;
    }
    const up = data.upsert;
    if (up && typeof up === 'object') for (const k in up) this._setPrice(k, up[k]);
    const del = data.deleted;
    if (Array.isArray(del)) for (const k of del) if (typeof k === 'string') this._setPrice(k, null);
    this.touch(ts);
  }

  _setPrice(key, lv) {
    const c0 = key.charCodeAt(0);
    if ((c0 !== 98 && c0 !== 97) || key.charCodeAt(3) !== 64) return; // "bid@" / "ask@"
    const bid = c0 === 98;
    const price = lv && lv.price !== undefined ? +lv.price : +key.slice(4);
    if (!Number.isFinite(price)) return;
    const pt = Math.round(price * this.inv);
    const rows = bid ? this.bids : this.asks;
    let lo = 0, hi = rows.length;
    while (lo < hi) { // first row not better than pt
      const m = (lo + hi) >> 1;
      if (bid ? rows[m].pt > pt : rows[m].pt < pt) lo = m + 1; else hi = m;
    }
    const found = lo < rows.length && rows[lo].pt === pt;
    if (!lv || !(lv.size > 0)) { if (found) rows.splice(lo, 1); return; }
    const row = {
      pt, size: lv.size,
      count: lv.order_count_reported ?? (lv.orders ? lv.orders.length : 0),
      orders: this.keepOrders === false ? null : lv.orders || null, osrc: null, os: 0, oe: 0,
    };
    if (found) rows[lo] = row; else rows.splice(lo, 0, row);
  }

  bestBid() { return firstRow(this.bids); }
  bestAsk() { return firstRow(this.asks); }

  /**
   * Price-keyed, best-first levels for one side: [{pt,size,count,orders}], at most `depth`.
   * Optional `stopPt`: stop once a level is beyond it (bids below / asks above).
   */
  levels(side, depth = Infinity, stopPt = null) {
    const rows = side === 'bid' ? this.bids : this.asks;
    const bid = side === 'bid';
    const out = [];
    let last = bid ? Infinity : -Infinity;
    for (let i = 0; i < rows.length && out.length < depth; i++) {
      const r = rows[i];
      if (r === null || r === undefined) continue;
      if (bid ? r.pt >= last : r.pt <= last) continue; // duplicate price or out of order
      if (stopPt !== null && (bid ? r.pt < stopPt : r.pt > stopPt)) break;
      last = r.pt;
      out.push(r);
    }
    return out;
  }

  /** Book for the API / WebSocket: [[pt,size,count(,orders)],...] per side. */
  snapshot(depth = 50, withOrders = false) {
    const map = (r) => {
      const a = [r.pt, r.size, r.count];
      if (withOrders) {
        let q = r.orders;
        if (!q && r.osrc) { try { q = r.orders = JSON.parse(r.osrc.latin1Slice(r.os, r.oe)); r.osrc = null; } catch { q = null; } }
        a.push(q ? q.map((o) => [String(o.exchange_order_id), o.quantity]) : []);
      }
      return a;
    };
    return { ts: this.ts, bids: this.levels('bid', depth).map(map), asks: this.levels('ask', depth).map(map) };
  }

  /** Number of non-empty price levels (both sides). */
  levelCount() {
    let n = 0;
    for (const r of this.bids) if (r) n++;
    for (const r of this.asks) if (r) n++;
    return n;
  }

  /** Heatmap column: resting size per pt within ±range ticks of mid. Returns null when the book is empty. */
  heatColumn(range) {
    const bb = this.bestBid(), ba = this.bestAsk();
    if (!bb && !ba) return null;
    const mid = bb && ba ? Math.round((bb.pt + ba.pt) / 2) : (bb || ba).pt;
    const lo = mid - range, hi = mid + range;
    const b = [], a = [];
    for (const r of this.levels('bid', Infinity, lo)) if (r.pt <= hi) b.push([r.pt, r.size]);
    for (const r of this.levels('ask', Infinity, hi)) if (r.pt >= lo) a.push([r.pt, r.size]);
    return { lo, hi, b, a };
  }
}

function firstRow(rows) {
  for (let i = 0; i < rows.length; i++) if (rows[i]) return rows[i];
  return null;
}
