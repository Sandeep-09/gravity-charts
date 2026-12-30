// Gives paper trading prices only: trades and book updates of a symbol, read from the chart's data hub.
// The hub is passed in, so this folder never imports the connection itself.

export function hubFeed(hub) {
  // Only the order-by-order feed (its rows name no provider) shows the volume ahead of an order exactly.
  const meta = root => {
    const m = hub.meta(root);
    if (!m) return null;
    return { ...m, currency: m.currency || (m.session?.tz === 'Asia/Kolkata' ? 'INR' : 'USD'), queue: !m.provider && m.bookType !== 'MBP' && m.kind !== 'INDEX' };
  };
  // Some symbols show scaled volume (lots x lot size / 10). Paper sizes are lots, so scale back.
  const sizeOf = root => { const m = hub.meta(root); return m?.displayVolumeDivisor && m.lotSize ? m.displayVolumeDivisor / m.lotSize : 1; };
  return {
    meta,
    roots: () => [...hub.symbols.keys()],
    last: root => hub.sym(root).lastPrice ?? null,
    onSymbols: fn => hub.on('symbols', fn),
    watch(root, { trade, book }) {
      const sym = hub.sym(root);
      hub.subscribe(root);
      const offs = [
        sym.on('trades', rows => { const k = sizeOf(root); trade(rows.map(t => ({ ts: t[0], price: t[1], size: t[2] * k, side: t[3] }))); }),
        sym.on('book', b => { const tick = sym.tick, k = sizeOf(root), side = rows => (rows || []).map(l => [+(l[0] * tick).toFixed(8), l[1] * k]); book({ ts: b.ts, bids: side(b.bids), asks: side(b.asks) }); }),
      ];
      return () => { for (const off of offs) off(); hub.unsubscribe(root); };
    },
  };
}
