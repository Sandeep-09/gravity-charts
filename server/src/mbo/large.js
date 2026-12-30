// Large orders from the moment they show until they trade or are pulled. One event per order, sent again under
// the same id as it changes. With order IDs it follows the order itself, also to another price; feeds with
// sizes per price only get "large levels", which may be many orders and are always an estimate.
const r2 = (x) => Math.round(x * 100) / 100;
const PATH = 20;          // price moves kept per order

class Records {
  constructor(settings, onEvent) { this.s = settings; this.onEvent = onEvent; this.map = new Map(); this.dirty = new Set(); this.flushAt = 0; this.dropped = 0; }

  /** Changes are gathered and sent at most every `largeEmitMs`. */
  flush(now, force = false) {
    if (!this.dirty.size || (!force && now < this.flushAt)) return;
    this.flushAt = now + this.s.largeEmitMs;
    const out = [...this.dirty]; this.dirty.clear();
    for (const r of out) this.onEvent(this.event(r));
  }

  event(r) {
    return { k: 'large', id: r.id, t: r.t, t2: r.t2, side: r.bid ? 1 : -1, pt: r.pt, size: r2(r.size), left: r2(r.left), traded: r2(r.traded), pulled: r2(r.pulled),
      state: r.state, active: r.state === 'resting', from: r.from, moves: r.moves, path: r.path, since: r.since, oid: r.oid, ...(r.oid === null ? { estimate: true } : {}) };
  }

  full() { if (this.map.size < this.s.largeMaxActive) return false; this.dropped++; return true; }

  /** Continuity is lost: what happens to these orders from here on is not known. */
  clear(now) {
    for (const r of this.map.values()) if (r.state === 'resting') { r.state = 'unknown'; r.t2 = now; this.dirty.add(r); }
    this.flush(now, true);
    this.map.clear();
  }

  list() { return [...this.map.values()].filter((r) => r.state === 'resting').map((r) => this.event(r)); }
}

/** Exact: called by the engine for every step in an order's life. */
export class LargeOrders extends Records {
  _open(o, now) {
    if (o.shown < this.s.largeMinSize || this.full()) return null;
    const r = { o, id: `G:${o.id}:${now}`, oid: o.id, t: now, t2: now, bid: o.bid, pt: o.pt, from: o.pt, size: o.shown, left: o.disp, traded: o.traded, pulled: 0,
      state: 'resting', moves: 0, path: [[now, o.pt]], since: o.aged ? o.born : null };
    this.map.set(o.id, r); this.dirty.add(r);
    return r;
  }

  _touch(r, o, now) {
    r.left = o.gone ? 0 : Math.max(0, o.disp - o.since); r.t2 = now;
    if (o.shown > r.size) r.size = o.shown;
    this.dirty.add(r);
  }

  /** First sight, another price, a larger size, or a refill. */
  shown(o, now) {
    const r = this.map.get(o.id);
    if (!r) return void this._open(o, now);
    if (r.o !== o) {
      if (r.pt !== o.pt || r.bid !== o.bid) { r.moves++; r.path = [...r.path, [now, o.pt]].slice(-PATH); }
      r.o = o; r.pt = o.pt; r.bid = o.bid;
    }
    r.state = 'resting';
    this._touch(r, o, now);
  }

  traded(o, qty, now) {
    const r = this.map.get(o.id);
    if (!r) return;
    r.traded += qty;                                  // a late print at its old price still belongs to it
    if (r.o === o) this._touch(r, o, now); else this.dirty.add(r);
  }

  pulled(o, qty, now) {
    const r = this.map.get(o.id);
    if (!r || r.o !== o) return;                      // it left that price for another one: a move
    r.pulled += qty;
    if (o.gone) r.state = 'pulled';
    this._touch(r, o, now);
  }

  filled(o, now) { const r = this.map.get(o.id); if (r?.o === o) { r.state = 'traded'; this._touch(r, o, now); } }
  forget(o) { if (this.map.get(o.id)?.o === o) this.map.delete(o.id); }
  lost(o, now) { const r = this.map.get(o.id); if (r?.o === o) { r.state = 'unknown'; r.t2 = now; this.dirty.add(r); this.map.delete(o.id); } }
}

/** Estimate: a price whose shown size is many times the middle size of the levels on its side. */
export class LargeLevels extends Records {
  /** map: price -> size as shown now; levels: how many the feed can show. */
  side(bid, map, levels, now) {
    const s = this.s, sizes = [...map.values()].sort((a, b) => a - b), mid = sizes[Math.floor((sizes.length - 1) / 2)] || 0;
    const need = sizes.length >= s.estLargeMinLevels ? Math.max(s.estLargeMinSize, mid * s.estLargeTimes) : Infinity;
    for (const [pt, size] of map) if (size >= need) {
      const key = pt * 2 + (bid ? 1 : 0);
      if (this.map.has(key) || this.full()) continue;
      this.map.set(key, { id: `V:${bid ? 'b' : 'a'}${pt}:${now}`, oid: null, t: now, t2: now, bid, pt, from: pt, size, left: size, traded: 0, pulled: 0,
        state: 'resting', moves: 0, path: null, since: null, need, endAt: 0 });
      this.dirty.add(this.map.get(key));
    }
    let edge = bid ? Infinity : -Infinity;
    for (const pt of map.keys()) edge = bid ? Math.min(edge, pt) : Math.max(edge, pt);
    for (const [key, r] of this.map) {
      if (r.bid !== bid) continue;
      if (!map.has(r.pt) && map.size >= levels && (bid ? r.pt < edge : r.pt > edge)) { this._end(key, r, 'unknown', now); continue; } // scrolled out of sight
      const size = map.get(r.pt) || 0;
      if (size !== r.left) { r.left = size; r.t2 = now; r.size = Math.max(r.size, size); this.dirty.add(r); }
      if (size >= r.need / 2) r.endAt = 0; else r.endAt ||= now + this.s.estMatchMs + 1; // give its prints time to arrive
    }
  }

  _end(key, r, state, now) { r.state = state; r.t2 = now; this.dirty.add(r); this.map.delete(key); }
  traded(bid, pt, qty) { const r = this.map.get(pt * 2 + (bid ? 1 : 0)); if (r) { r.traded += qty; this.dirty.add(r); } }
  pulled(bid, pt, qty) { const r = this.map.get(pt * 2 + (bid ? 1 : 0)); if (r) { r.pulled += qty; this.dirty.add(r); } }
  clock(now) {
    for (const [key, r] of this.map) if (r.endAt && r.endAt <= now) this._end(key, r, r.traded + r.pulled === 0 ? 'unknown' : r.traded >= r.pulled ? 'traded' : 'pulled', now);
    this.flush(now);
  }
}
