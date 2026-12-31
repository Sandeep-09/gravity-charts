// Tick bars (a fixed number of trades) and range bars (a fixed price range) from recorded trades. Pure.

/**
 * Builds bars trade by trade. Rows are [ts, price, size, side, ...] in the order they were recorded.
 *  - tick:N closes after N trades.
 *  - range:N holds trades while high - low stays within N price ticks. The trade that would exceed it opens
 *    the next bar at its own price: jumps are left as they traded and no bar is invented to fill them.
 *  - Every session starts a new bar, so bars are the same whichever trade the history starts with, once a
 *    session is loaded from its open.
 */
export class TradeBarBuilder {
  constructor({ kind, size, tick, sessionOf, coverage }) {
    Object.assign(this, { kind, size, tick, sessionOf, coverage });
    this.bars = []; this.session = null;
  }
  /** Adds one trade; returns true when it opened a bar. */
  add([ts, price, size, side]) {
    const pt = Math.round(price / this.tick);
    let b = this.bars[this.bars.length - 1];
    const t = b && ts < b.t ? b.t : ts; // a late trade cannot open a bar in the past
    const session = this.sessionOf(t);
    const opens = !b || session !== this.session || (this.kind === 'tick' ? b.n >= this.size
      : Math.max(this.hi, pt) - Math.min(this.lo, pt) > this.size);
    if (opens) {
      b = { t, o: price, h: price, l: price, c: price, v: 0, bv: 0, sv: 0, n: 0, fp: [], fpm: new Map(), fpDirty: false };
      if (this.coverage) b.flowCoverage = this.coverage;
      this.bars.push(b); this.session = session; this.hi = this.lo = pt;
    }
    if (pt > this.hi) this.hi = pt; if (pt < this.lo) this.lo = pt;
    if (price > b.h) b.h = price; if (price < b.l) b.l = price;
    b.c = price; b.v += size; b.n++;
    if (side > 0) b.bv += size; else b.sv += size;
    let e = b.fpm.get(pt); if (!e) b.fpm.set(pt, e = [0, 0]);
    e[side > 0 ? 1 : 0] += size;
    b.fpDirty = true;
    return opens;
  }
}

/** Joins an older page to `rows`. The page ends at the time `rows` starts, so that instant comes from the page. */
export function joinOlder(page, rows) {
  if (!page.length) return rows;
  const end = page[page.length - 1][0];
  let i = 0; while (i < rows.length && rows[i][0] <= end) i++;
  return page.concat(i ? rows.slice(i) : rows);
}

const key = (r) => r[0] + '|' + r[1] + '|' + r[2] + '|' + r[3] + '|' + r[4] + '|' + r[5];
/** Live trades that a history answer does not hold yet. Equal rows are counted, not just looked up. */
export function unseen(live, rows) {
  if (!live.length) return [];
  const from = live.reduce((t, r) => Math.min(t, r[0]), Infinity), have = new Map();
  for (let i = rows.length - 1; i >= 0 && rows[i][0] >= from; i--) have.set(key(rows[i]), (have.get(key(rows[i])) || 0) + 1);
  return live.filter((r) => { const n = have.get(key(r)) || 0; if (n) have.set(key(r), n - 1); return !n; });
}
