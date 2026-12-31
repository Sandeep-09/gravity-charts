// Simulated orders for the strategy tester. `createBroker` is sent into the sandbox as text, so it must not use
// anything from outside itself.
//
// What it assumes, always the less favourable choice where a bar does not tell:
//  - an order given on a bar works during the next bar only; a market order fills at that bar's open;
//  - market and stop orders pay the slippage, limit orders do not, and price must trade through a limit;
//  - a price that opens beyond a stop fills at the open;
//  - when a bar reaches both the stop loss and the target, the stop loss came first;
//  - a position opened inside a bar can be stopped out in that bar, but does not reach its target in it.
export function createBroker(opts) {
  'use strict'; opts = opts || {};
  const pos = (v, d) => (Number.isFinite(+v) && +v >= 0 ? +v : d), start = pos(opts.equity, 100000), point = pos(opts.pointValue, 1) || 1, slip = pos(opts.slippage, 0) * pos(opts.tick, 0), perUnit = pos(opts.commission, 0), percent = pos(opts.commissionPct, 0) / 100, sizing = opts.sizing || {};
  const MAX = 20000, fills = [], trades = [], equity = [], times = [];
  let bar = null, index = -1, size = 0, entry = 0, cash = start, orders = [], stop = null, target = null, paid = 0, openT = 0, fees = 0, refused = 0, broke = false, inBar = false;
  const value = price => cash + size * (price - entry) * point, near = v => Math.round(v * 1e8) / 1e8;
  function fill(qty, price, why) {
    if (!qty || fills.length >= MAX) return; const fee = Math.abs(qty) * perUnit + Math.abs(qty) * price * point * percent; cash -= fee; fees += fee;
    fills.push({ t: bar.t, i: index, qty: near(qty), price, why });
    if (size && Math.sign(qty) !== Math.sign(size)) {
      const closed = Math.min(Math.abs(qty), Math.abs(size)), side = Math.sign(size), gross = side * closed * (price - entry) * point, share = closed / Math.abs(size), entryFee = paid * share, exitFee = fee * closed / Math.abs(qty);
      cash += gross; paid -= entryFee; trades.push({ side, size: near(closed), openT, openPrice: entry, closeT: bar.t, closePrice: price, pnl: gross - entryFee - exitFee, fees: entryFee + exitFee, why });
      const rest = near(Math.abs(qty) - closed); size = near(size - side * closed); if (!size) { stop = target = null; paid = 0; }
      if (rest) { size = -side * rest; entry = price; openT = bar.t; paid = fee - exitFee; }
    } else { entry = (Math.abs(size) * entry + Math.abs(qty) * price) / (Math.abs(size) + Math.abs(qty)); if (!size) openT = bar.t; size = near(size + qty); paid += fee; }
  }
  const wanted = (o, price) => {
    if (o.to != null) return near(o.to - size); if (o.qty != null) return o.side * o.qty;
    const worth = price * point; let n = sizing.type === 'percent' ? Math.max(0, value(price)) * pos(sizing.value, 10) / 100 / worth : sizing.type === 'cash' ? pos(sizing.value, 0) / worth : pos(sizing.value, 1);
    if (sizing.type === 'percent' || sizing.type === 'cash') n = Math.floor(n / (pos(sizing.step, 1) || 1) + 1e-9) * (pos(sizing.step, 1) || 1); return o.side * n;
  };
  const take = (o, price, why) => { const q = wanted(o, price); if (!q) { if (o.to == null) refused++; return false; } fill(q, price, why); if (size && Math.sign(size) === Math.sign(q)) { if (o.stop != null) stop = o.stop; if (o.target != null) target = o.target; } return true; };
  /** The stop loss and the target of the open position, over what the bar did after `from`. */
  function protect(from, targets) {
    if (!size) return; const long = size > 0, hitStop = stop != null && (long ? bar.l <= stop : bar.h >= stop), hitTarget = targets && target != null && (long ? bar.h > target : bar.l < target);
    if (hitStop) fill(-size, (long ? Math.min(from, stop) : Math.max(from, stop)) - (long ? slip : -slip), 'stop loss'); else if (hitTarget) fill(-size, long ? Math.max(from, target) : Math.min(from, target), 'target');
  }
  const price = v => { if (v == null) return null; if (typeof v !== 'number' || !Number.isFinite(v)) throw new TypeError('An order price must be a number'); return v; };
  const amount = v => { if (v == null) return null; if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new TypeError('An order size must be a number above 0'); return v; };
  const place = (side, qty, o = {}) => {
    if (!inBar) throw new Error('Orders belong inside onBar'); if (typeof qty === 'object' && qty) { o = qty; qty = o.size; } if (orders.length >= 100) throw new RangeError('Up to 100 orders a bar');
    if (o.limit != null && o.stop != null) throw new Error('Give an order a limit or a stop price, not both'); orders.push({ side, qty: amount(qty), limit: price(o.limit), trigger: price(o.stop), stop: price(o.stopLoss), target: price(o.takeProfit) });
  };
  const account = Object.freeze({ get position() { return size; }, get entryPrice() { return size ? entry : NaN; }, get equity() { return bar ? value(bar.c) : start; }, get trades() { return trades.length; } });
  return {
    api: {
      account, buy: (qty, o) => place(1, qty, o), sell: (qty, o) => place(-1, qty, o),
      exit: () => { if (!inBar) throw new Error('Orders belong inside onBar'); orders.push({ to: 0, limit: null, trigger: null }); },
      protect: (o = {}) => { if (!inBar) throw new Error('Orders belong inside onBar'); if (size) { stop = price(o.stopLoss); target = price(o.takeProfit); } },
    },
    /** A new bar: work the orders of the bar before. The script has not seen this bar yet. */
    bar(b, i) {
      bar = b; index = i; inBar = false; const work = broke ? [] : orders; orders = [];
      for (const o of work) if (o.limit == null && o.trigger == null) take(o, b.o + (o.to != null ? Math.sign(o.to - size) : o.side) * slip, o.to != null ? 'exit' : 'market');
      protect(b.o, true);
      for (const o of work) {
        let p = null; if (o.limit != null) { if (o.side > 0 ? b.o <= o.limit : b.o >= o.limit) p = b.o; else if (o.side > 0 ? b.l < o.limit : b.h > o.limit) p = o.limit; }
        else if (o.trigger != null) { if (o.side > 0 ? b.o >= o.trigger : b.o <= o.trigger) p = b.o + o.side * slip; else if (o.side > 0 ? b.h >= o.trigger : b.l <= o.trigger) p = o.trigger + o.side * slip; }
        if (p != null) { const had = Math.sign(size); if (take(o, p, o.limit != null ? 'limit' : 'stop') && size && Math.sign(size) !== had) protect(p, false); }
      }
      inBar = true;
    },
    close(b) { inBar = false; const v = value(b.c); equity.push(v); times.push(b.t); if (v <= 0 && !broke) { broke = true; orders = []; } },
    result: () => ({ start, equity: Float64Array.from(equity), times: Float64Array.from(times), trades, fills, fees, refused, broke, waiting: orders.length, open: size ? { size, entry, openT, pnl: bar ? size * (bar.c - entry) * point : 0 } : null }),
  };
}
