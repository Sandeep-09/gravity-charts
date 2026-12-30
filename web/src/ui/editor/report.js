// The numbers of a strategy test, worked out in the page from the fills and the equity the sandbox sent back.
const num = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
/** Check and cut down what the sandbox returned; null when it is not a test result. */
export function cleanAccount(a, bars) {
  if (!a || !(a.equity instanceof Float64Array) || a.equity.length !== bars.length) return null; const known = new Set(bars.map(b => b.t)), words = ['market', 'exit', 'limit', 'stop', 'stop loss', 'target'];
  const trades = (Array.isArray(a.trades) ? a.trades : []).slice(0, 20000).filter(t => t && known.has(t.openT) && known.has(t.closeT) && [t.size, t.openPrice, t.closePrice, t.pnl].every(Number.isFinite)).map(t => ({ side: t.side < 0 ? -1 : 1, size: t.size, openT: t.openT, openPrice: t.openPrice, closeT: t.closeT, closePrice: t.closePrice, pnl: t.pnl, fees: num(t.fees), why: words.includes(t.why) ? t.why : '' }));
  const fills = (Array.isArray(a.fills) ? a.fills : []).slice(0, 20000).filter(f => f && Number.isInteger(f.i) && bars[f.i]?.t === f.t && Number.isFinite(f.qty) && Number.isFinite(f.price)).map(f => ({ i: f.i, t: f.t, qty: f.qty, price: f.price, why: words.includes(f.why) ? f.why : '' }));
  return { start: num(a.start), equity: Float64Array.from(a.equity, v => num(v)), trades, fills, fees: num(a.fees), refused: num(a.refused), broke: a.broke === true, waiting: num(a.waiting), open: a.open && Number.isFinite(a.open.size) ? { size: a.open.size, entry: num(a.open.entry), pnl: num(a.open.pnl) } : null };
}
export function summary(a) {
  const end = a.equity.length ? a.equity[a.equity.length - 1] : a.start; let top = a.start, drop = 0, dropPct = 0; for (const v of a.equity) { top = Math.max(top, v); if (top - v > drop) drop = top - v; if (top > 0) dropPct = Math.max(dropPct, (top - v) / top); }
  const won = a.trades.filter(t => t.pnl > 0), lost = a.trades.filter(t => t.pnl < 0), sum = l => l.reduce((s, t) => s + t.pnl, 0), n = a.trades.length;
  return { net: end - a.start, netPct: a.start ? (end - a.start) / a.start : null, end, drop, dropPct, trades: n, won: won.length, lost: lost.length, winRate: n ? won.length / n : null, profitFactor: lost.length ? sum(won) / -sum(lost) : null, average: n ? sum(a.trades) / n : null, avgWin: won.length ? sum(won) / won.length : null, avgLoss: lost.length ? sum(lost) / lost.length : null, fees: a.fees };
}
/** Fill marks for the chart: buys below their bar, sells above. */
export const tradeMarks = (a, bars) => a.fills.slice(-1000).map(f => ({ kind: 'label', i: f.i, t: f.t, price: f.qty > 0 ? bars[f.i].l : bars[f.i].h, position: f.qty > 0 ? 'below' : 'above', text: `${f.qty > 0 ? '+' : '−'}${Math.abs(f.qty)}`, color: f.qty > 0 ? 'theme:up' : 'theme:down' }));
