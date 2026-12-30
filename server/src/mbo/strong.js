// Strong levels: prices near the touch where many orders have rested for a long time and the size is well
// above usual. Looked at every `strongEvalMs`. A price must pass all tests without a break for `strongHoldMs`
// before it is marked, and keeps its place until it fails one, so marks do not swap back and forth.
const r2 = (x) => Math.round(x * 100) / 100;

export class StrongLevels {
  constructor(settings, onEvent) { this.s = settings; this.onEvent = onEvent; this.at = 0; this.map = new Map(); }

  clock(eng, now) {
    if (now < this.at) return;
    this.at = now + this.s.strongEvalMs;
    if (!eng.known) return;
    const { b, a } = eng.touch();
    this._side(eng, true, b, now); this._side(eng, false, a, now);
  }

  _side(eng, bid, best, now) {
    const s = this.s, side = eng.side(bid), found = [], sizes = [];
    for (let d = 0; best !== null && d <= s.strongTicks; d++) {
      const pt = bid ? best - d : best + d, L = side.get(pt);
      if (!L) continue;
      let size = 0, orders = 0, born = now;
      for (const o of L) { const q = o.disp - o.since; if (q > 0) { size += q; orders++; if (o.born < born) born = o.born; } }
      if (!orders) continue;
      sizes.push(size);
      if (orders >= s.strongMinOrders && now - born >= s.strongMinAgeMs) found.push({ pt, size, orders, oldest: now - born });
    }
    sizes.sort((x, y) => x - y);
    const usual = sizes[Math.floor((sizes.length - 1) / 2)] || 0, pass = new Map();
    if (sizes.length >= s.strongMinLevels) for (const x of found) if (x.size >= usual * s.strongTimes) pass.set(x.pt, x);
    let marked = 0;
    for (const [key, r] of this.map) {
      if (r.bid !== bid) continue;
      const x = pass.get(r.pt);
      if (!x) { this.map.delete(key); if (r.on) this._emit(r, now, false, side.has(r.pt) ? 'weaker' : 'gone'); continue; }
      Object.assign(r, x, { usual, max: Math.max(r.max, x.size) });
      pass.delete(r.pt);
      if (r.on) marked++;
    }
    for (const x of pass.values()) this.map.set(x.pt * 2 + (bid ? 1 : 0), { ...x, bid, usual, max: x.size, t: now, on: false });
    const next = [...this.map.values()].filter((r) => r.bid === bid && !r.on && now - r.t >= s.strongHoldMs).sort((x, y) => y.size - x.size);
    for (const r of next.slice(0, Math.max(0, s.strongMarks - marked))) { r.on = true; this._emit(r, now, true, null); }
  }

  _event(r, now, active, end) {
    return { k: 'strong', id: `H:${r.bid ? 'b' : 'a'}${r.pt}:${r.t}`, t: r.t, t2: now, side: r.bid ? 1 : -1, pt: r.pt, size: r2(r.max), left: r2(r.size), orders: r.orders,
      oldest: r.oldest, usual: r2(r.usual), active, end };
  }
  _emit(r, now, active, end) { this.onEvent(this._event(r, now, active, end)); }

  list(now) { return [...this.map.values()].filter((r) => r.on).map((r) => this._event(r, now, true, null)); }

  /** Continuity is lost: marks end, and the waiting starts again. */
  clear(now) { for (const r of this.map.values()) if (r.on) this._emit(r, now, false, 'unknown'); this.map.clear(); this.at = 0; }
}
