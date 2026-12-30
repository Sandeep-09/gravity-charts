// Live side of a formula chart: a symbol state that asks the server for nothing itself, and a bar series
// that follows the ordinary series of each symbol in the formula.
import { Emitter, barTime, registerSymbolMeta, symbolMeta, tradeInterval } from '../../util.js';
import { formulaBars, formulaTick, parseFormula } from './formula.js';

const cache = new Map();
/** Parsed formula of a root such as "=NQ/GC", or null when a stored one is damaged. */
export function formulaOf(root) {
  if (!cache.has(root)) {
    let f = null; try { f = parseFormula(root); } catch { /* reported by the series */ }
    if (cache.size > 100) cache.clear();
    cache.set(root, f);
  }
  return cache.get(root);
}
export const formulaSymbols = root => formulaOf(root)?.symbols || [];

export class FormulaSymbol extends Emitter {
  constructor(hub, root) {
    super();
    this.hub = hub; this.root = root;
    // "INDEX" is the existing kind for prices without volume, book or trades
    this.meta = { root, symbol: root, name: root.slice(1), kind: 'INDEX', formula: true, exchange: 'Formula', live: true,
      volumeAvailable: false, orderFlow: 'unavailable', depthLevels: 0, quantityUnit: '', ...formulaTick(NaN) };
    this.followSession();
    this.book = null; this.tape = []; this.big = []; this.bigMin = Infinity; this.dayVolLive = 0;
    this.lastPrice = null; this.lastTs = null;
  }
  get tick() { return this.meta.tick; }
  /** Sessions are those of the first symbol; called again when the symbol list arrives. */
  followSession() {
    const name = formulaSymbols(this.root)[0], first = symbolMeta(this.hub.meta(name) || name);
    this.meta.session = first?.session;
    this.meta.tz = first?.tz || (first?.provider === 'Dhan' ? 'Asia/Kolkata' : undefined);
    registerSymbolMeta(this.meta);
  }
  setPrice(price, ts) { this.lastPrice = price; this.lastTs = ts; }
  fullTape() { return this.tape; }
  // no prints, book or big trades exist for a formula
  loadBig() {} ensureTape() {} setBigMin() {} addBig() {} onTrades() {} onPrice() {}
}

export class FormulaSeries extends Emitter {
  constructor(hub, root, tf) {
    super();
    this.hub = hub; this.root = root; this.tf = tf;
    this.sym = hub.sym(root); this.refs = 0; this.bars = []; this.buffer = null; this.scaled = false;
    this.formula = formulaOf(root);
    this.problem = !this.formula ? 'This formula cannot be read' : tradeInterval(tf) ? 'Formula charts need a time interval' : null;
    this.legs = this.problem ? [] : this.formula.symbols.map(s => hub.getSeries(s, tf));
    this._unsub = this.legs.flatMap(leg => [
      leg.on('reset', () => { if (this.ready) { this.build(); this.emit('reset'); } }),
      leg.on('prepend', () => { if (this.ready) { const n = this.bars.length; this.build(); this.emit('prepend', Math.max(0, this.bars.length - n)); } }),
      leg.on('update', (appended, since) => { if (this.ready) { const n = this.bars.length; this.build(since); this.emit('update', this.bars.length > n); } }),
      leg.on('loading', () => this.emit('loading')),
      leg.on('error', e => this.emit('error', e)),
    ]);
    if (this.ready) this.build();
  }
  get tfms() { return typeof this.tf === 'number' ? this.tf * 1000 : 60000; }
  get ready() { return this.legs.every(l => l.ready); }
  get error() { return this.problem || this.legs.find(l => l.error)?.error || null; }
  get loading() { return this.legs.find(l => l.loading)?.loading || null; }
  /** The symbol with the shortest history decides how far back the formula goes. */
  shortest() { return this.legs.reduce((a, l) => (!a || (l.bars[0]?.t ?? Infinity) > (a.bars[0]?.t ?? Infinity) ? l : a), null); }
  get hasMore() { return !!this.shortest()?.hasMore; }
  get loadingMore() { return this.legs.some(l => l.loadingMore); }
  loadMore(want = 0) { return this.shortest()?.loadMore(want); }
  build(since = -Infinity) {
    if (this.problem) return;
    const from = since === -Infinity ? since : barTime(since, this.tf, this.root);
    let keep = this.bars.length; while (keep > 0 && this.bars[keep - 1].t >= from) keep--;
    const fresh = formulaBars(this.formula.tree, this.legs.map(l => l.bars), from);
    if (from === -Infinity) this.bars = fresh; else this.bars.splice(keep, this.bars.length - keep, ...fresh);
    const last = this.bars[this.bars.length - 1];
    if (!last) return;
    if (!this.scaled) { Object.assign(this.sym.meta, formulaTick(last.c)); this.scaled = true; } // fixed once, so the axis does not jump
    this.sym.setPrice(last.c, Math.min(...this.legs.map(l => l.sym.lastTs ?? last.t)));
  }
  note() {
    if (this.problem) return this.problem;
    if (this.ready && !this.bars.length) return 'These symbols have no bars at the same times on this interval';
    return 'High and low are taken from the open and close only. Times that a symbol lacks have no bar';
  }
  release() {
    if (--this.refs > 0) return;
    for (const u of this._unsub) u();
    for (const l of this.legs) l.release();
    this.hub.dropSeries(this);
  }
}
