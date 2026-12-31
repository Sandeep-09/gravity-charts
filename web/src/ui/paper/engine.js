// Paper trading engine: SIMULATION ONLY. Pure: no DOM, network, timers or storage.
// Trades and book updates go in; simulated fills come out. FILL_MODEL below is shown in the ticket: keep both in step.

import { DAY, isNseSymbol, sessionStart, tzOffset } from '../../util.js';

export const STATE_VERSION = 2;
export const TYPES = ['market', 'limit', 'stop', 'stop-limit', 'take', 'take-limit', 'scale'];
export const TIFS = ['GTC', 'DAY', 'IOC', 'FOK'];
export const START_BALANCE = { USD: 100000, INR: 1000000 };
const MAX_DONE = 600, MAX_FILLS = 1000, MAX_TRADES = 1000, MAX_WORKING = 200;
const BOOK_SEEN_MS = 5000, BOOK_AGE_MS = 60000;

export const FILL_MODEL = [
  'Every order is simulated in this browser. Nothing is sent to a broker.',
  'Market orders fill at the next price update: they walk the visible book, then your slippage is added against you. Without a fresh book they use the next trade.',
  'A limit order fills only when a trade goes through its price. A touch is not enough.',
  'With order-by-order data, a limit order can also fill at its price once the volume ahead of it has traded or left. That can fill it in parts.',
  'Stop and take orders trigger on the last trade. The fill is the worse of the trade and the book, plus slippage.',
  'Orders do not fill while no chart tab is open, and missed prices are not replayed.',
];

const isNum = v => v !== null && v !== '' && typeof v !== 'boolean' && Number.isFinite(+v);
const pos = v => isNum(v) && +v > 0;
const num = (v, d) => (isNum(v) ? +v : d);
const cents = v => Math.round((v + Number.EPSILON) * 100) / 100;
const dirOf = side => (side === 'buy' ? 1 : -1);
const dayRoot = currency => (currency === 'INR' ? 'NIFTY' : 'NQ');
const obj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const LIMITED = new Set(['limit', 'stop-limit', 'take-limit']);
const TRIGGERED = new Set(['stop', 'stop-limit', 'take', 'take-limit']);

export function roundTick(price, tick) { return isNum(price) && tick > 0 ? +(Math.round(+price / tick) * tick).toFixed(8) : null; }

// ------------------------------------------------------------------ state
export function defaultSettings() {
  return {
    slippageTicks: 1, maxSlipTicks: 40,
    fees: { USD: { perUnit: 2.25, percent: 0 }, INR: { perUnit: 0, percent: 0.03 } },
    margin: { NQ: 18000, GC: 11000 }, marginPercent: 15,
    confirm: true, maxContracts: 10, maxShares: 500, maxOrdersDay: 50, maxLossDay: 0,
    agent: { mode: 'confirm', maxQty: 1, maxPerDay: 5, symbols: [] },
  };
}
const newAccount = (currency, balance, now) => ({ currency, start: balance, cash: balance, realized: 0, fees: 0, peak: balance, maxDrawdown: 0, openedAt: now });

export function defaultState(now = Date.now()) {
  return { v: STATE_VERSION, createdAt: now, updatedAt: now, seq: 0, settings: defaultSettings(),
    accounts: { USD: newAccount('USD', START_BALANCE.USD, now), INR: newAccount('INR', START_BALANCE.INR, now) },
    instruments: {}, marks: {}, orders: [], fills: [], positions: {}, trades: [], day: {} };
}

export function cleanSettings(raw, base = defaultSettings()) {
  const s = structuredClone(base);
  if (!obj(raw)) return s;
  const atLeast = (k, min, whole) => { if (isNum(raw[k])) s[k] = Math.max(min, whole ? Math.floor(+raw[k]) : +raw[k]); };
  atLeast('slippageTicks', 0); atLeast('maxSlipTicks', 0); atLeast('marginPercent', 0.1); atLeast('maxLossDay', 0);
  atLeast('maxContracts', 1, true); atLeast('maxShares', 1, true); atLeast('maxOrdersDay', 0, true);
  if (typeof raw.confirm === 'boolean') s.confirm = raw.confirm;
  for (const c of Object.keys(s.fees)) for (const k of ['perUnit', 'percent']) if (isNum(raw.fees?.[c]?.[k])) s.fees[c][k] = Math.max(0, +raw.fees[c][k]);
  if (obj(raw.margin)) for (const [k, v] of Object.entries(raw.margin)) { if (pos(v)) s.margin[k] = +v; else delete s.margin[k]; }
  if (obj(raw.agent)) {
    const a = raw.agent;
    if (['off', 'confirm', 'limits'].includes(a.mode)) s.agent.mode = a.mode;
    if (isNum(a.maxQty)) s.agent.maxQty = Math.max(1, Math.floor(+a.maxQty));
    if (isNum(a.maxPerDay)) s.agent.maxPerDay = Math.max(0, Math.floor(+a.maxPerDay));
    if (Array.isArray(a.symbols)) s.agent.symbols = a.symbols.map(x => String(x).trim().toUpperCase()).filter(Boolean).slice(0, 100);
  }
  return s;
}

const usableOrder = o => obj(o) && typeof o.id === 'string' && typeof o.root === 'string' && ['buy', 'sell'].includes(o.side) && TYPES.includes(o.type)
  && pos(o.qty) && isNum(o.filled) && (!LIMITED.has(o.type) || pos(o.limit)) && (!TRIGGERED.has(o.type) || pos(o.stop));

/** Any stored value becomes a usable state. Rows that make no sense are dropped, never repaired by guessing. */
export function normalizeState(raw, now = Date.now()) {
  const s = defaultState(now);
  if (!obj(raw) || raw.v !== STATE_VERSION) return s;
  for (const k of ['createdAt', 'updatedAt', 'seq']) s[k] = num(raw[k], s[k]);
  const base = defaultSettings();
  if (obj(raw.settings?.margin)) base.margin = {};
  s.settings = cleanSettings(raw.settings, base);
  for (const c of Object.keys(s.accounts)) if (obj(raw.accounts?.[c])) for (const k of Object.keys(s.accounts[c])) if (k !== 'currency') s.accounts[c][k] = num(raw.accounts[c][k], s.accounts[c][k]);
  const rows = (v, ok) => (Array.isArray(v) ? v.filter(ok) : []);
  s.orders = rows(raw.orders, usableOrder);
  s.fills = rows(raw.fills, f => obj(f) && pos(f.qty) && pos(f.price));
  s.trades = rows(raw.trades, t => obj(t) && isNum(t.net));
  if (obj(raw.positions)) for (const [k, p] of Object.entries(raw.positions)) if (obj(p) && isNum(p.qty) && +p.qty && pos(p.avg) && obj(p.trip)) s.positions[k] = p;
  if (obj(raw.marks)) for (const [k, v] of Object.entries(raw.marks)) if (pos(v)) s.marks[k] = +v;
  if (obj(raw.instruments)) for (const [k, v] of Object.entries(raw.instruments)) { const i = cleanInstrument(v); if (i) s.instruments[k] = i; }
  if (obj(raw.day)) s.day = raw.day;
  return s;
}

// ------------------------------------------------------------------ instruments
/** Needs a tick and a point value; without them profit cannot be worked out, so the symbol is refused. */
export function cleanInstrument(m) {
  if (!obj(m) || !pos(m.tick) || !pos(m.pointValue)) return null;
  const kind = String(m.kind || 'FUT');
  return { symbol: String(m.symbol || m.root || ''), tick: +m.tick, pointValue: +m.pointValue, decimals: Math.max(0, Math.min(8, Math.floor(num(m.decimals, 2)))),
    currency: m.currency === 'INR' ? 'INR' : 'USD', kind, unit: kind === 'EQ' ? 'shares' : m.currency === 'INR' ? 'lots' : 'contracts',
    queue: m.queue === true, tradable: kind !== 'INDEX' && m.volumeAvailable !== false };
}

/** The end of the trading day that contains `ts`: 15:30 in India, 17:00 New York elsewhere. */
export function dayEnd(ts, root) {
  if (isNseSymbol(root)) { const end = sessionStart(ts, root) + 375 * 60000; return ts < end ? end : end + DAY; }
  const at = t => { const off = tzOffset('America/New_York', t); return Math.floor((t + off) / DAY) * DAY + 17 * 3600000 - off; };
  const end = at(ts);
  return ts < end ? end : at(ts + DAY);
}

/** Whole units that lose no more than `risk` if the stop fills with slippage, fees both ways included. */
export function sizeFromRisk({ risk, entry, stop, instrument, feePerUnit = 0, slippageTicks = 0 }) {
  if (!pos(risk) || !pos(entry) || !pos(stop) || !instrument || +entry === +stop) return null;
  const perUnit = (Math.abs(entry - stop) + slippageTicks * instrument.tick) * instrument.pointValue + 2 * feePerUnit;
  return { qty: Math.floor(risk / perUnit + 1e-9), perUnit: cents(perUnit) };
}

// ------------------------------------------------------------------ engine
export class PaperEngine {
  constructor(state, { now = Date.now } = {}) { this.now = now; this.state = normalizeState(state, now()); this.books = new Map(); }

  toJSON() { return structuredClone(this.state); }
  setInstrument(root, meta) { const i = cleanInstrument(meta); if (root && i) this.state.instruments[root] = i; return i; }
  instrument(root) { return this.state.instruments[root] || null; }
  account(currency) { return this.state.accounts[currency]; }
  position(root) { return this.state.positions[root] || null; }
  working(root) { return this.state.orders.filter(o => o.status === 'working' && (!root || o.root === root)); }
  order(id) { return this.state.orders.find(o => o.id === id) || null; }
  mark(root) { return this.state.marks[root] ?? null; }
  id(prefix) { return prefix + ++this.state.seq; }
  setSettings(patch) { this.state.settings = cleanSettings(patch, this.state.settings); this.touch(); }
  touch() { this.state.updatedAt = Math.max(this.state.updatedAt + 1, this.now()); }

  book(root) {
    const b = this.books.get(root), now = this.now();
    return b && now - b.seen <= BOOK_SEEN_MS && Math.abs(now - b.ts) <= BOOK_AGE_MS ? b : null;
  }
  quote(root) { const b = this.book(root); return { bid: b?.bids[0]?.[0] ?? null, ask: b?.asks[0]?.[0] ?? null }; }
  feeFor(root, qty, price) {
    const i = this.instrument(root), f = this.state.settings.fees[i.currency];
    return cents(qty * f.perUnit + qty * price * i.pointValue * f.percent / 100);
  }
  /** An estimate: your own amount per contract, else the full value for shares and a percentage for futures. */
  marginFor(root, price) {
    const i = this.instrument(root), s = this.state.settings;
    if (s.margin[root]) return s.margin[root];
    return cents(price * i.pointValue * (i.kind === 'EQ' ? 1 : s.marginPercent / 100));
  }

  summary(currency) {
    const a = this.account(currency), rows = [];
    let open = 0, margin = 0, exposure = 0, unmarked = 0;
    for (const p of Object.values(this.state.positions)) {
      const i = this.instrument(p.root);
      if (!i || i.currency !== currency) continue;
      const mark = this.mark(p.root), pnl = mark == null ? null : cents((mark - p.avg) * p.qty * i.pointValue);
      const value = Math.abs(p.qty) * (mark ?? p.avg) * i.pointValue, m = Math.abs(p.qty) * this.marginFor(p.root, p.avg);
      if (pnl == null) unmarked++; else open += pnl;
      margin += m; exposure += value;
      rows.push({ ...p, mark, pnl, value: cents(value), margin: cents(m) });
    }
    const equity = cents(a.cash + open);
    return { currency, start: a.start, cash: a.cash, realized: a.realized, fees: a.fees, open: cents(open), equity, margin: cents(margin), available: cents(equity - margin),
      exposure: cents(exposure), leverage: equity > 0 ? exposure / equity : null, returnPct: a.start > 0 ? (equity / a.start - 1) * 100 : null, unmarked, positions: rows };
  }

  /** One trade is one round trip, from flat to flat, after fees. */
  stats(currency) {
    const all = this.state.trades.filter(t => t.currency === currency), a = this.account(currency);
    const wins = all.filter(t => t.net > 0), losses = all.filter(t => t.net < 0), sum = r => r.reduce((x, t) => x + t.net, 0);
    const profit = sum(wins), loss = -sum(losses);
    return { trades: all.length, wins: wins.length, losses: losses.length, winRate: all.length ? wins.length / all.length * 100 : null,
      profitFactor: loss > 0 ? profit / loss : null, net: cents(profit - loss), average: all.length ? cents((profit - loss) / all.length) : null,
      averageWin: wins.length ? cents(profit / wins.length) : null, averageLoss: losses.length ? cents(-loss / losses.length) : null,
      maxDrawdown: a.maxDrawdown, maxDrawdownPct: a.peak > 0 ? a.maxDrawdown / a.peak * 100 : 0 };
  }

  // ---------------------------------------------------------------- daily counters
  dayOf(currency) {
    const key = dayEnd(this.now(), dayRoot(currency));
    let d = this.state.day[currency];
    if (!d || d.key !== key) d = this.state.day[currency] = { key, orders: 0, agent: 0, net: 0 };
    return d;
  }

  // ---------------------------------------------------------------- checks
  closing(root, side, qty) { const p = this.position(root); return !!p && Math.sign(p.qty) !== dirOf(side) && qty <= Math.abs(p.qty); }

  /** Validates a request without changing anything. Returns {ok, order, estimate} or {ok:false, reason}. */
  check(req = {}) {
    const no = reason => ({ ok: false, reason });
    const i = this.instrument(req.root), s = this.state.settings;
    if (!i) return no('This symbol has no tick size or point value, so it cannot be simulated.');
    if (!i.tradable) return no('An index has a price only and cannot be traded, even on paper.');
    if (!['buy', 'sell'].includes(req.side)) return no('Choose buy or sell.');
    if (!TYPES.includes(req.type)) return no('Choose an order type.');
    if (!pos(req.qty) || !Number.isInteger(+req.qty)) return no('Enter a whole number for the size.');
    const { root, side, type } = req, qty = +req.qty, tif = TIFS.includes(req.tif) ? req.tif : 'GTC', dir = dirOf(side);
    const reduceOnly = !!req.reduceOnly, closing = this.closing(root, side, qty), p = this.position(root);
    if (reduceOnly && (!p || Math.sign(p.qty) === dir)) return no('Reduce only: there is no position for this order to reduce.');
    const largest = i.unit === 'shares' ? s.maxShares : s.maxContracts;
    if (qty > largest && !closing) return no(`The largest order allowed is ${largest} ${i.unit}. Change it in the paper settings.`);
    const day = this.dayOf(i.currency);
    if (!closing && s.maxOrdersDay && day.orders >= s.maxOrdersDay) return no(`Daily limit reached: ${s.maxOrdersDay} orders. Orders that close a position are still allowed.`);
    if (!closing && s.maxLossDay && day.net <= -s.maxLossDay) return no('Daily loss limit reached. Orders that close a position are still allowed.');
    if (this.working().length >= MAX_WORKING) return no(`Too many working orders (${MAX_WORKING}).`);

    const limited = LIMITED.has(type), triggered = TRIGGERED.has(type), mark = this.mark(root), q = this.quote(root);
    if (limited && !pos(req.limit)) return no('Enter a limit price.');
    if (triggered && !pos(req.stop)) return no('Enter a trigger price.');
    const limit = limited ? roundTick(req.limit, i.tick) : null, stop = triggered ? roundTick(req.stop, i.tick) : null;
    if (triggered && (tif === 'IOC' || tif === 'FOK')) return no('Orders with a trigger can be GTC or Day only.');
    if (triggered && mark == null) return no('Waiting for the first trade before a trigger order can be placed.');
    if (type.startsWith('stop') && (stop - mark) * dir <= 0) return no(side === 'buy' ? 'A buy stop must be above the last trade.' : 'A sell stop must be below the last trade.');
    if (type.startsWith('take') && (stop - mark) * dir >= 0) return no(side === 'buy' ? 'A buy take order must be below the last trade.' : 'A sell take order must be above the last trade.');

    let prices = null;
    if (type === 'scale') {
      const { from, to, count } = req.scale || {};
      if (!pos(from) || !pos(to)) return no('Enter the first and last price of the scale.');
      if (!Number.isInteger(+count) || +count < 2 || +count > 20) return no('A scale has 2 to 20 orders.');
      if (qty < +count) return no('The size must be at least one unit for each order of the scale.');
      if (tif === 'IOC' || tif === 'FOK') return no('Scale orders can be GTC or Day only.');
      prices = Array.from({ length: +count }, (_, k) => roundTick(+from + (to - from) * k / (count - 1), i.tick));
    }
    const near = side === 'buy' ? q.ask : q.bid;
    const ref = type === 'scale' ? prices.reduce((a, b) => a + b, 0) / prices.length : limit ?? stop ?? near ?? mark;
    if (ref == null) return no('No price yet for this symbol.');
    const target = pos(req.target) ? roundTick(req.target, i.tick) : null, stopLoss = pos(req.stopLoss) ? roundTick(req.stopLoss, i.tick) : null;
    if ((target || stopLoss) && reduceOnly) return no('A reduce-only order cannot carry a stop or target.');
    for (const r of prices || [ref]) {
      if (target && (target - r) * dir <= 0) return no(`The target must be ${side === 'buy' ? 'above' : 'below'} the entry price.`);
      if (stopLoss && (stopLoss - r) * dir >= 0) return no(`The stop must be ${side === 'buy' ? 'below' : 'above'} the entry price.`);
    }
    const adding = reduceOnly || closing ? 0 : p && Math.sign(p.qty) !== dir ? qty - Math.abs(p.qty) : qty;
    const margin = cents(adding * this.marginFor(root, ref)), summary = this.summary(i.currency);
    if (adding > 0 && margin > summary.available) return no('Not enough paper buying power for this size.');
    const fees = cents(this.feeFor(root, qty, ref) * (closing || reduceOnly ? 1 : 2));
    const risk = stopLoss ? cents((Math.abs(ref - stopLoss) + s.slippageTicks * i.tick) * qty * i.pointValue + fees) : null;
    return { ok: true, order: { root, side, type, qty, tif, reduceOnly, limit, stop, target, stopLoss, prices, note: String(req.note || '').slice(0, 500) },
      estimate: { price: ref, margin, fees, risk, reward: target ? cents(Math.abs(target - ref) * qty * i.pointValue - fees) : null, value: cents(qty * ref * i.pointValue), currency: i.currency, unit: i.unit } };
  }

  /** The owner's limits for orders proposed by agents. `automatic` says whether this one may go in without asking. */
  checkAgent(req) {
    const a = this.state.settings.agent, c = this.check(req);
    if (a.mode === 'off') return { ok: false, automatic: false, reason: 'Agent orders are switched off.' };
    if (!c.ok) return { ...c, automatic: false };
    const why = +req.qty > a.maxQty ? `Larger than the agent limit of ${a.maxQty}.`
      : a.symbols.length && !a.symbols.includes(req.root.toUpperCase()) ? 'This symbol is not on the agent list.'
        : this.dayOf(this.instrument(req.root).currency).agent >= a.maxPerDay ? `The agent limit of ${a.maxPerDay} orders a day is reached.` : null;
    return { ...c, automatic: a.mode === 'limits' && !why, limitReason: why };
  }

  // ---------------------------------------------------------------- orders
  place(req, { origin = 'ticket', agent = null, proposalId = null } = {}) {
    const c = this.check(req);
    if (!c.ok) return c;
    const now = this.now(), o = c.order, i = this.instrument(o.root), day = this.dayOf(i.currency);
    const base = { root: o.root, symbol: i.symbol, side: o.side, tif: o.tif, reduceOnly: o.reduceOnly, target: o.target, stopLoss: o.stopLoss, note: o.note, origin, agent, proposalId,
      expiresAt: o.tif === 'DAY' ? dayEnd(now, dayRoot(i.currency)) : null, now };
    let orders;
    if (o.type === 'scale') {
      const n = o.prices.length, each = Math.floor(o.qty / n), extra = o.qty % n, group = this.id('s');
      orders = o.prices.map((limit, k) => this.add({ ...base, type: 'limit', limit, stop: null, qty: each + (k < extra ? 1 : 0), group }));
    } else orders = [this.add({ ...base, type: o.type, limit: o.limit, stop: o.stop, qty: o.qty })];
    day.orders += orders.length;
    if (agent) day.agent++;
    this.trim(); this.touch();
    return { ok: true, orders, estimate: c.estimate };
  }
  add(o) {
    const { now, ...rest } = o, q = this.quote(o.root);
    const order = { id: this.id('o'), ...rest, filled: 0, avgFill: null, fees: 0, status: 'working', reason: '', createdAt: now, updatedAt: now, triggeredAt: null,
      fresh: true, ahead: null, queueTs: 0, ref: (o.side === 'buy' ? q.ask : q.bid) ?? this.mark(o.root) };
    this.state.orders.push(order);
    return order;
  }
  close(root, { fraction = 1 } = {}) {
    const p = this.position(root);
    if (!p) return { ok: false, reason: 'There is no open position.' };
    return this.place({ root, side: p.qty > 0 ? 'sell' : 'buy', type: 'market', qty: Math.max(1, Math.round(Math.abs(p.qty) * fraction)), reduceOnly: true }, { origin: 'position' });
  }
  reverse(root) {
    const p = this.position(root);
    if (!p) return { ok: false, reason: 'There is no open position.' };
    return this.place({ root, side: p.qty > 0 ? 'sell' : 'buy', type: 'market', qty: Math.abs(p.qty) * 2 }, { origin: 'position' });
  }
  cancel(id, reason = 'Cancelled by you.') {
    const o = this.order(id);
    if (!o || o.status !== 'working') return false;
    this.end(o, 'cancelled', reason); this.touch();
    return true;
  }
  cancelAll(root) { const list = this.working(root); for (const o of list) this.cancel(o.id); return list.length; }
  end(o, status, reason = '') { o.status = status; o.reason = reason; o.fresh = false; o.ahead = null; o.updatedAt = this.now(); }

  modify(id, patch) {
    const o = this.order(id);
    if (!o || o.status !== 'working') return { ok: false, reason: 'Only a working order can be changed.' };
    const i = this.instrument(o.root), dir = dirOf(o.side), mark = this.mark(o.root), next = { limit: o.limit, stop: o.stop, qty: o.qty };
    for (const k of ['limit', 'stop']) if (patch[k] != null) {
      if (o[k] == null || !pos(patch[k])) return { ok: false, reason: 'Enter a valid price.' };
      next[k] = roundTick(patch[k], i.tick);
    }
    if (patch.stop != null && !o.triggeredAt) {
      const gap = (next.stop - mark) * dir;
      if (o.type.startsWith('stop') ? gap <= 0 : gap >= 0) return { ok: false, reason: 'That trigger price would fire at once.' };
    }
    if (patch.qty != null) {
      const largest = i.unit === 'shares' ? this.state.settings.maxShares : this.state.settings.maxContracts;
      if (!Number.isInteger(+patch.qty) || +patch.qty <= o.filled) return { ok: false, reason: 'The size must be a whole number above what is already filled.' };
      if (+patch.qty > largest && !o.reduceOnly) return { ok: false, reason: `The largest order allowed is ${largest} ${i.unit}.` };
      next.qty = +patch.qty;
    }
    // A new price, or more size, goes to the back of the queue, as it would on an exchange.
    if (next.limit !== o.limit || next.qty > o.qty) { o.ahead = null; o.queueTs = 0; o.fresh = !TRIGGERED.has(o.type) || !!o.triggeredAt; }
    Object.assign(o, next, { updatedAt: this.now() }); this.touch();
    return { ok: true, order: o };
  }

  // ---------------------------------------------------------------- market data
  /** book: {ts, bids:[[price,size]], asks:[[price,size]]}, best first, sizes in tradable units. */
  onBook(root, book) {
    if (!obj(book) || !Array.isArray(book.bids) || !Array.isArray(book.asks)) return [];
    this.books.set(root, { ts: num(book.ts, this.now()), seen: this.now(), bids: book.bids, asks: book.asks });
    const events = [];
    if (this.book(root)) for (const o of this.working(root)) {
      if (o.status !== 'working') continue;
      if (this.ready(o)) this.take(o, null, events);
      if (o.status === 'working' && this.resting(o)) this.updateQueue(o);
    }
    return this.finish(root, events);
  }

  /** trade: {ts, price, size, side}; side 1 = buyer took, -1 = seller took. */
  onTrade(root, trade) {
    if (!pos(trade?.price) || !this.instrument(root)) return [];
    const price = +trade.price, events = [], used = { n: 0 };
    this.state.marks[root] = price;
    for (const o of this.working(root)) {
      if (o.status !== 'working') continue;   // an earlier fill in this loop may have cancelled it
      if (TRIGGERED.has(o.type) && !o.triggeredAt) {
        const gap = (price - o.stop) * dirOf(o.side);
        if (o.type.startsWith('stop') ? gap < 0 : gap > 0) continue;
        o.triggeredAt = this.now(); o.fresh = true;
        events.push({ kind: 'trigger', order: o });
      }
      if (this.ready(o)) this.take(o, price, events);
      if (o.status === 'working' && this.resting(o)) this.rest(o, trade, events, used);
    }
    if (this.position(root)) this.markEquity(root);
    return this.finish(root, events);
  }

  ready(o) { return !LIMITED.has(o.type) ? !TRIGGERED.has(o.type) || !!o.triggeredAt : o.fresh && (!TRIGGERED.has(o.type) || !!o.triggeredAt); }
  resting(o) { return LIMITED.has(o.type) && !o.fresh && (!TRIGGERED.has(o.type) || !!o.triggeredAt); }

  /** The order meets the market now. A limit order tries this once, then rests. */
  take(o, tradePrice, events) {
    const i = this.instrument(o.root), s = this.state.settings, dir = dirOf(o.side), left = o.qty - o.filled, limited = LIMITED.has(o.type), book = this.book(o.root);
    const levels = book ? (o.side === 'buy' ? book.asks : book.bids).filter(l => l[1] > 0 && (!limited || (l[0] - o.limit) * dir <= 1e-9)) : [];
    let qty = 0, value = 0, last = null;
    for (const [price, size] of levels) { const n = Math.min(left - qty, size); qty += n; value += n * price; last = price; if (qty >= left) break; }
    qty = Math.floor(qty + 1e-9);
    let price = null;
    if (!limited) {
      if (last == null && tradePrice == null) return;             // nothing to price it with yet
      if (last != null) { const got = Math.min(left, levels.reduce((a, l) => a + l[1], 0)); price = (value + (left - got) * last) / left; }
      if (price == null) price = tradePrice;
      else if (tradePrice != null && o.triggeredAt) price = dir > 0 ? Math.max(price, tradePrice) : Math.min(price, tradePrice);
      qty = left; price += dir * s.slippageTicks * i.tick;
      if (o.type === 'market' && !o.reduceOnly && s.maxSlipTicks && o.ref != null && (price - o.ref) * dir > s.maxSlipTicks * i.tick + 1e-9) {
        this.end(o, 'cancelled', `Price moved more than ${s.maxSlipTicks} ticks before the fill.`); events.push({ kind: 'cancel', order: o }); return;
      }
    } else if (qty > 0) {
      price = value / qty + dir * s.slippageTicks * i.tick;
      if ((price - o.limit) * dir > 0) price = o.limit;
    } else if (tradePrice != null && (o.limit - tradePrice) * dir > i.tick / 1000) { qty = left; price = o.limit; }
    if (o.tif === 'FOK' && qty < left) { this.end(o, 'cancelled', 'Fill or kill: the whole size was not available.'); events.push({ kind: 'cancel', order: o }); return; }
    if (qty > 0) this.fill(o, qty, price, 'taker', events);
    o.fresh = false;
    if (o.status !== 'working') return;
    if (o.tif === 'IOC') { this.end(o, 'cancelled', o.filled ? 'Immediate or cancel: the rest was cancelled.' : 'Immediate or cancel: nothing was available at this price.'); events.push({ kind: 'cancel', order: o }); }
  }

  rest(o, trade, events, used) {
    const i = this.instrument(o.root), dir = dirOf(o.side), beyond = (o.limit - trade.price) * dir, eps = i.tick / 1000;
    if (beyond > eps) return this.fill(o, o.qty - o.filled, o.limit, 'maker', events);
    // At the price: only sellers fill a bid (and buyers an offer), and only once the volume ahead has gone.
    if (Math.abs(beyond) > eps || !i.queue || o.ahead == null || +trade.side !== -dir || !pos(trade.size)) return;
    if (num(trade.ts, 0) <= o.queueTs) return;                    // the last book update already shows this trade
    const reach = Math.max(0, trade.size - o.ahead - used.n);
    o.ahead = Math.max(0, o.ahead - trade.size);
    const qty = Math.min(o.qty - o.filled, Math.floor(reach));
    if (qty > 0) { used.n += qty; this.fill(o, qty, o.limit, 'maker', events); }
  }

  /** Volume ahead: the size at our price when we joined. It can never be more than what the book shows there now. */
  updateQueue(o) {
    const i = this.instrument(o.root), b = this.book(o.root);
    if (!i.queue || !b) return;
    const side = o.side === 'buy' ? b.bids : b.asks, dir = dirOf(o.side), eps = i.tick / 1000;
    if (!side.length) return;
    if ((side.at(-1)[0] - o.limit) * dir > eps) return;            // deeper than the visible book: still unknown
    const shown = side.find(l => Math.abs(l[0] - o.limit) <= eps)?.[1] ?? 0;
    o.ahead = o.ahead == null ? shown : Math.min(o.ahead, shown);
    o.queueTs = b.ts;
  }

  // ---------------------------------------------------------------- fills
  fill(o, qty, price, liquidity, events) {
    const now = this.now(), i = this.instrument(o.root), dir = dirOf(o.side), before = this.position(o.root);
    if (o.reduceOnly) {
      if (!before || Math.sign(before.qty) === dir) { this.end(o, 'cancelled', 'Reduce only: the position was already closed.'); events.push({ kind: 'cancel', order: o }); return; }
      qty = Math.min(qty, Math.abs(before.qty));
    }
    price = +price.toFixed(8);
    const fee = this.feeFor(o.root, qty, price), a = this.account(i.currency);
    const closed = before && Math.sign(before.qty) !== dir ? Math.min(qty, Math.abs(before.qty)) : 0, opened = qty - closed;
    const realized = closed ? cents((price - before.avg) * closed * Math.sign(before.qty) * i.pointValue) : 0;
    const feeClose = cents(fee * closed / qty), feeOpen = cents(fee - feeClose);
    if (closed) {
      const t = before.trip;
      t.realized = cents(t.realized + realized); t.fees = cents(t.fees + feeClose); t.exitValue += closed * price; t.exitQty += closed;
      before.qty += dir * closed; before.updatedAt = now;
      if (!before.qty) {
        this.state.trades.push({ id: this.id('t'), root: o.root, symbol: before.symbol, currency: i.currency, side: t.side, qty: t.exitQty, entry: t.entryValue / t.entryQty, exit: t.exitValue / t.exitQty,
          openedAt: t.openedAt, closedAt: now, gross: t.realized, fees: t.fees, net: cents(t.realized - t.fees), note: t.note, agent: t.agent });
        delete this.state.positions[o.root];
      }
    }
    if (opened) {
      const p = this.state.positions[o.root] ||= { root: o.root, symbol: i.symbol, qty: 0, avg: 0, openedAt: now, updatedAt: now,
        trip: { side: o.side, openedAt: now, realized: 0, fees: 0, entryValue: 0, entryQty: 0, exitValue: 0, exitQty: 0, note: o.note || '', agent: o.agent || null } };
      const held = Math.abs(p.qty);
      p.avg = (p.avg * held + price * opened) / (held + opened); p.qty += dir * opened; p.updatedAt = now;
      p.trip.fees = cents(p.trip.fees + feeOpen); p.trip.entryValue += opened * price; p.trip.entryQty += opened;
    }
    a.cash = cents(a.cash + realized - fee); a.realized = cents(a.realized + realized); a.fees = cents(a.fees + fee);
    this.dayOf(i.currency).net = cents(this.dayOf(i.currency).net + realized - fee);
    o.avgFill = ((o.avgFill || 0) * o.filled + price * qty) / (o.filled + qty);
    o.filled += qty; o.fees = cents(o.fees + fee); o.updatedAt = now;
    if (o.filled >= o.qty) this.end(o, 'filled');
    const f = { id: this.id('f'), orderId: o.id, root: o.root, symbol: o.symbol, currency: i.currency, side: o.side, qty, price, ts: now, fee, realized, liquidity, role: o.role || (opened ? 'entry' : 'exit'), agent: o.agent };
    this.state.fills.push(f);
    events.push({ kind: 'fill', order: o, fill: f });
    if (o.oco) this.shrinkPair(o, qty);
    if ((o.target || o.stopLoss) && opened) this.addExits(o, opened);
    this.markEquity(o.root);
  }

  /** Stop and target start with the first fill and grow with each further one. */
  addExits(entry, qty) {
    const side = entry.side === 'buy' ? 'sell' : 'buy', oco = 'x' + entry.id, now = this.now();
    for (const [role, type, price] of [['target', 'limit', entry.target], ['stop', 'stop', entry.stopLoss]]) {
      if (!price) continue;
      const leg = this.working(entry.root).find(x => x.oco === oco && x.role === role);
      if (leg) { leg.qty += qty; leg.ahead = null; leg.updatedAt = now; continue; }
      this.add({ root: entry.root, symbol: entry.symbol, side, type, limit: role === 'target' ? price : null, stop: role === 'stop' ? price : null, qty, tif: 'GTC', reduceOnly: true,
        target: null, stopLoss: null, note: '', origin: 'exit', agent: entry.agent, proposalId: null, expiresAt: null, now, role, oco, parentId: entry.id });
    }
  }
  shrinkPair(o, qty) {
    for (const x of this.working(o.root)) if (x.oco === o.oco && x.id !== o.id) {
      x.qty -= qty; x.updatedAt = this.now();
      if (x.qty <= x.filled) this.end(x, 'cancelled', `The ${o.role} order filled first.`);
    }
  }

  finish(root, events) {
    if (events.length) {
      const p = this.position(root);
      for (const o of this.working(root)) if (o.reduceOnly && (!p || Math.sign(p.qty) === dirOf(o.side))) { this.end(o, 'cancelled', 'The position was closed.'); events.push({ kind: 'cancel', order: o }); }
      this.trim(); this.touch();
    }
    return events;
  }
  markEquity(root) {
    const { currency } = this.instrument(root), a = this.account(currency), { equity } = this.summary(currency);
    a.peak = Math.max(a.peak, equity); a.maxDrawdown = Math.max(a.maxDrawdown, cents(a.peak - equity));
  }
  expire() {
    const now = this.now(), out = this.working().filter(o => o.expiresAt && o.expiresAt <= now);
    for (const o of out) this.end(o, 'cancelled', 'Day order: the trading day ended.');
    if (out.length) this.touch();
    return out;
  }

  // ---------------------------------------------------------------- account
  setNote(tradeId, note) { const t = this.state.trades.find(x => x.id === tradeId); if (!t) return false; t.note = String(note).slice(0, 500); this.touch(); return true; }
  reset(currency, balance) {
    const now = this.now(), same = root => this.instrument(root)?.currency === currency;
    if (!pos(balance)) return false;
    this.state.accounts[currency] = newAccount(currency, cents(+balance), now);
    for (const k of ['orders', 'fills', 'trades']) this.state[k] = this.state[k].filter(x => !same(x.root));
    for (const root of Object.keys(this.state.positions)) if (same(root)) delete this.state.positions[root];
    delete this.state.day[currency]; this.touch();
    return true;
  }
  trim() {
    const s = this.state, done = s.orders.filter(o => o.status !== 'working');
    if (done.length > MAX_DONE) { const drop = new Set(done.slice(0, done.length - MAX_DONE).map(o => o.id)); s.orders = s.orders.filter(o => !drop.has(o.id)); }
    if (s.fills.length > MAX_FILLS) s.fills = s.fills.slice(-MAX_FILLS);
    if (s.trades.length > MAX_TRADES) s.trades = s.trades.slice(-MAX_TRADES);
  }
}
