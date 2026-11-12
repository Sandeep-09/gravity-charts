// Pure analytics: MotiveWave AggregateFilter port (from bigtrades-tap/bigtrades.py) and value area.

const f32 = Math.fround;

class Fill {
  constructor(t, price, vol, ask, aoid) {
    this.t = t;
    this.price = f32(price);
    this.vol = f32(vol);
    this.ask = ask;
    this.aoid = aoid;
    this.pv = 0;
    this.merged = false;
    this.n = 1;
  }

  merge(o) {
    const m = Object.create(Fill.prototype);
    m.t = o.t;
    m.vol = f32(this.vol + o.vol);
    const pv = this.merged ? this.pv : f32(this.price * this.vol);
    m.pv = pv + f32(o.price * o.vol); // double sum, as in the Python reference
    m.merged = true;
    m.price = f32(m.pv / m.vol);
    m.ask = o.ask;
    m.aoid = o.aoid;
    m.n = this.n + o.n;
    return m;
  }
}

const isZeroId = (id) => id === null || id === undefined || id === '' || id === '0' || id === 0;

/**
 * MotiveWave AggregateFilter:
 *  1. by order: consecutive fills with the same non-zero aggressor id merge; a different or zero id flushes.
 *  2. by period: consecutive groups merge while side and price match and t - group_first_t <= periodMs.
 *  3. keep merged volume >= minSize (float32 compare). Price = float32 VWAP; t, side, id from the last fill.
 */
export class AggregateFilter {
  constructor(minSize, emit, { byOrder = true, periodMs = 100 } = {}) {
    this.min = f32(minSize);
    this.emit = emit;
    this.byOrder = byOrder;
    this.period = periodMs;
    this.order = null;
    this.group = null;
    this.groupStart = 0;
  }

  /** t ms, price, vol, side (+1 buy aggressor / -1 sell), aggressor id */
  tick(t, price, vol, side, aoid) {
    const f = new Fill(t, price, vol, side > 0, isZeroId(aoid) ? null : String(aoid));
    if (this.byOrder) this._byOrder(f); else this._byPeriod(f);
  }

  flush() {
    if (this.order) { this._byPeriod(this.order); this.order = null; }
    if (this.group) { this._filter(this.group); this.group = null; }
  }

  _byOrder(f) {
    if (f.aoid === null) {
      if (this.order) this._byPeriod(this.order);
      this.order = null;
      this._byPeriod(f);
    } else if (this.order && this.order.aoid === f.aoid) {
      this.order = this.order.merge(f);
    } else {
      if (this.order) this._byPeriod(this.order);
      this.order = f;
    }
  }

  _byPeriod(f) {
    if (this.period <= 0) { this._filter(f); return; }
    const g = this.group;
    if (g && g.ask === f.ask && g.price === f.price && f.t - this.groupStart <= this.period) {
      this.group = g.merge(f);
    } else {
      if (g) this._filter(g);
      this.group = f;
      this.groupStart = f.t;
    }
  }

  _filter(f) {
    if (f.vol >= this.min) this.emit(f);
  }
}

/** trades: iterable of [ts, price, size, side, aggId] in recording order -> [[ts,price,size,side,fills,aggId]]. */
export function bigTrades(trades, minSize = 1, opts = {}) {
  const out = [];
  const flt = new AggregateFilter(minSize, (f) => {
    out.push([f.t, Math.round(f.price * 1e6) / 1e6, f.vol, f.ask ? 1 : -1, f.n, f.aoid]);
  }, opts);
  for (const t of trades) flt.tick(t[0], t[1], t[2], t[3], t[4]);
  flt.flush();
  return out;
}

/**
 * Value area over profile rows [[pt, sellVol, buyVol], ...] sorted by pt ascending.
 * Start at the POC (highest total; first one on ties), then repeatedly add the larger of the row directly
 * below and the row directly above (a tie goes to the row below) until the total reaches va * total.
 */
export function valueArea(rows, va = 0.7) {
  if (!rows.length) return { poc: null, vah: null, val: null, total: 0 };
  const tot = rows.map((r) => r[1] + r[2]);
  let poc = 0, total = 0;
  for (let i = 0; i < tot.length; i++) { total += tot[i]; if (tot[i] > tot[poc]) poc = i; }
  const target = va * total;
  let lo = poc, hi = poc, acc = tot[poc];
  while (acc < target && (lo > 0 || hi < tot.length - 1)) {
    const below = lo > 0 ? tot[lo - 1] : -1;
    const above = hi < tot.length - 1 ? tot[hi + 1] : -1;
    if (below >= above) { lo--; acc += below; } else { hi++; acc += above; }
  }
  return { poc: rows[poc][0], vah: rows[hi][0], val: rows[lo][0], total };
}
