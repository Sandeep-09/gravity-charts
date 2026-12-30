// Size added and pulled per price over three sliding windows, plus fixed-width columns for history.
// Every change goes into one ring; each window has its own tail, so a change costs O(1) amortised.

export class Fifo {
  constructor() { this.a = []; this.h = 0; }
  get size() { return this.a.length - this.h; }
  push(x) { this.a.push(x); }
  peek() { return this.a[this.h]; }
  shift() {
    const x = this.a[this.h]; this.a[this.h++] = undefined;
    if (this.h > 1024 && this.h * 2 > this.a.length) { this.a = this.a.slice(this.h); this.h = 0; }
    return x;
  }
  clear() { this.a = []; this.h = 0; }
}

const START = 1024;

export class FlowWindows {
  constructor({ flowWindowsMs, flowMaxEntries, flowStoreMs }, onColumn = null) {
    this.win = flowWindowsMs;
    this.max = Math.max(START, 2 ** Math.floor(Math.log2(flowMaxEntries)));
    this.storeMs = flowStoreMs; this.onColumn = onColumn;
    this.overflow = 0;
    this.clear();
  }

  clear() {
    this._alloc(START);
    this.head = 0; this.tail = [0, 0, 0];      // absolute positions
    this.cells = new Map();                    // key -> Float64Array [add,pull per window, live entries]
    this.col = new Map(); this.colT = 0; this.now = 0;
  }

  /** Hand over the unfinished column, for example before a reset. */
  flush() {
    if (this.col.size && this.onColumn) this.onColumn(this.colT, this.col);
    this.col = new Map();
  }

  _alloc(n) { this.cap = n; this.t = new Float64Array(n); this.k = new Float64Array(n); this.v = new Float64Array(n); }

  _grow() {
    const { t, k, v, cap } = this;
    this._alloc(cap * 2);
    for (let i = this.tail[2]; i < this.head; i++) {
      const a = i & (cap - 1), b = i & (this.cap - 1);
      this.t[b] = t[a]; this.k[b] = k[a]; this.v[b] = v[a];
    }
  }

  /** qty > 0 is size added, qty < 0 is size pulled. */
  push(ms, bid, pt, qty) {
    if (!qty) return;
    this.advance(ms);
    if (this.head - this.tail[2] === this.cap) {
      if (this.cap < this.max) this._grow();
      else { const old = this.tail[2]; for (let w = 0; w < 3; w++) if (this.tail[w] === old) this._drop(w); this.overflow++; }
    }
    const i = this.head++ & (this.cap - 1), key = pt * 2 + (bid ? 1 : 0);
    this.t[i] = this.now; this.k[i] = key; this.v[i] = qty;
    let c = this.cells.get(key);
    if (!c) this.cells.set(key, (c = new Float64Array(7)));
    const o = qty > 0 ? 0 : 1, q = Math.abs(qty);
    c[o] += q; c[2 + o] += q; c[4 + o] += q; c[6]++;
    let x = this.col.get(key);
    if (!x) this.col.set(key, (x = [0, 0]));
    x[o] += q;
  }

  _drop(w) {
    const i = this.tail[w]++ & (this.cap - 1), key = this.k[i], qty = this.v[i], c = this.cells.get(key);
    if (!c) return;
    c[w * 2 + (qty > 0 ? 0 : 1)] -= Math.abs(qty);
    if (w === 2 && --c[6] === 0) this.cells.delete(key); // exact zero again, no rounding left behind
  }

  advance(ms) {
    if (ms <= this.now) return;
    this.now = ms;
    const ct = Math.floor(ms / this.storeMs) * this.storeMs;
    if (ct !== this.colT) {
      this.flush(); this.colT = ct;
    }
    for (let w = 0; w < 3; w++) {
      const cut = ms - this.win[w];
      while (this.tail[w] < this.head && this.t[this.tail[w] & (this.cap - 1)] <= cut) this._drop(w);
    }
  }

  /** {b, a}: [pt, add, pull] x 3 windows as flat rows [pt, add1, pull1, add2, pull2, add3, pull3], inside [lo, hi]. */
  rows(lo = -Infinity, hi = Infinity) {
    const b = [], a = [];
    for (const [key, c] of this.cells) {
      const bid = Math.abs(key % 2) === 1, pt = (key - (bid ? 1 : 0)) / 2;
      if (pt < lo || pt > hi) continue;
      (bid ? b : a).push([pt, r4(c[0]), r4(c[1]), r4(c[2]), r4(c[3]), r4(c[4]), r4(c[5])]);
    }
    b.sort((x, y) => y[0] - x[0]); a.sort((x, y) => x[0] - y[0]);
    return { b, a };
  }
}

const r4 = (x) => Math.round(x * 1e4) / 1e4;

/** One history column: {b, a} rows [pt, added, pulled] inside [lo, hi]. */
export function columnRows(map, lo = -Infinity, hi = Infinity) {
  const b = [], a = [];
  for (const [key, x] of map) {
    const bid = Math.abs(key % 2) === 1, pt = (key - (bid ? 1 : 0)) / 2;
    if (pt >= lo && pt <= hi) (bid ? b : a).push([pt, r4(x[0]), r4(x[1])]);
  }
  b.sort((x, y) => y[0] - x[0]); a.sort((x, y) => x[0] - y[0]);
  return { b, a };
}
