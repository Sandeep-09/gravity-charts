// A small seeded market that writes recorder lines and keeps the true answers next to them.
export function rng(seed) { let x = seed >>> 0; return () => { x = (x + 0x6D2B79F5) >>> 0; let t = x; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/**
 * Yields {line} buffers. truth: size added and cancelled per side|price, icebergs by order id, and the final queues.
 * `lag` lets a book update and its trade print swap places.
 */
export function simulate({ steps = 2000, seed = 1, depth = 40, perLevel = 4, keyed = true, lag = true, stepMs = 20, snapshotEvery = 500, eat = 30, t0 = 1_700_000_000_000 } = {}) {
  const rand = rng(seed), int = (n) => Math.floor(rand() * n), lines = [];
  const book = { bid: new Map(), ask: new Map() }, truth = { add: 0, pull: 0, icebergs: new Map(), trades: 0, queues: book };
  let seq = 0, id = 1000, agg = 5000, ms = t0;
  const push = (type, data) => lines.push(Buffer.from(JSON.stringify({ event_schema: 1, session: 'sim', seq: ++seq, received_at_ms: ms, type, replay: false, data })));
  const order = (size, hidden = 0) => ({ id: String(id++), size, hidden, shown: size, traded: 0 });
  const lv = (pt, q) => ({ is_ask: false, price: pt / 4, size: q.reduce((a, o) => a + o.size, 0), order_count_reported: q.length, orders: q.map((o) => ({ exchange_order_id: o.id, quantity: o.size })) });
  const sorted = (k) => [...book[k]].sort((a, b) => (k === 'bid' ? b[0] - a[0] : a[0] - b[0]));
  const full = (k) => Object.fromEntries(sorted(k).map(([pt, q], i) => [`${k}:${i}`, lv(pt, q)]));
  const rows = { bid: 0, ask: 0 };
  const depthLine = (k, pt) => {
    if (keyed) { const q = book[k].get(pt); return push('depth_pdiff', q ? { upsert: { [`${k}@${pt / 4}`]: lv(pt, q) }, deleted: [] } : { upsert: {}, deleted: [`${k}@${pt / 4}`] }); }
    const upsert = full(k), n = book[k].size, deleted = [];
    for (let i = n; i < rows[k]; i++) deleted.push(`${k}:${i}`);
    rows[k] = n; push('depth_diff', { upsert, deleted });
  };
  for (let i = 0; i < depth; i++) {
    book.bid.set(4000 - i, Array.from({ length: perLevel }, () => order(1 + int(9))));
    book.ask.set(4001 + i, Array.from({ length: perLevel }, () => order(1 + int(9))));
  }
  const snapshot = () => { rows.bid = book.bid.size; rows.ask = book.ask.size; push('checkpoint', { book_known: true, book: { ...full('bid'), ...full('ask') } }); };
  snapshot();
  for (let n = 1; n <= steps; n++) {
    ms += stepMs;
    const k = rand() < 0.5 ? 'bid' : 'ask', prices = sorted(k), r = rand();
    if (r < 0.35 || prices.length < 5) {                // new order, sometimes with hidden size
      const best = prices[0]?.[0] ?? (k === 'bid' ? 4000 : 4001), pt = k === 'bid' ? best - int(depth) : best + int(depth);
      const o = order(1 + int(9), rand() < 0.1 ? 10 + int(20) : 0);
      if (!book[k].has(pt)) book[k].set(pt, []);
      book[k].get(pt).push(o); truth.add += o.size; depthLine(k, pt);
    } else if (r < 0.7) {                               // cancel, or change size
      const [pt, q] = prices[int(prices.length)], j = int(q.length), o = q[j], way = rand();
      if (way < 0.6) { truth.pull += o.size; q.splice(j, 1); if (!q.length) book[k].delete(pt); }
      else if (way < 0.8 && o.size > 1) { const d = 1 + int(o.size - 1); o.size -= d; truth.pull += d; }
      else { const d = 1 + int(5); o.size += d; o.shown += d; truth.add += d; }
      depthLine(k, pt);
    } else {                                            // an aggressor eats the front of the book
      let want = 1 + int(eat);
      const a = String(agg++), prints = [], touched = new Set();
      while (want > 0 && book[k].size > 3) {
        const [pt, q] = sorted(k)[0], o = q[0], x = Math.min(want, o.size);
        want -= x; o.size -= x; o.traded += x; truth.trades++; touched.add(pt);
        prints.push(() => push('trade', { source_at_ms: ms, price: pt / 4, volume_float: x, is_ask_tick: k === 'ask', exchange_order_id: o.id, aggregate_exchange_order_id: a }));
        if (o.traded > o.shown) truth.icebergs.set(o.id, o);
        if (!o.size) {
          q.shift();
          if (o.hidden) { o.size = Math.min(o.first ??= o.shown, o.hidden); o.hidden -= o.size; q.push(o); }
          if (!q.length) book[k].delete(pt);
        }
      }
      const show = () => { for (const pt of touched) depthLine(k, pt); };
      if (lag && rand() < 0.4) { show(); for (const p of prints) p(); } else { for (const p of prints) p(); show(); }
    }
    if (n % snapshotEvery === 0) snapshot();
  }
  ms += 5000; push('metrics', {});
  return { lines, truth };
}
