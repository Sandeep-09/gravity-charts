import { font } from '../../chart/theme.js';
import { formatFootprintVolume as volume } from '../../chart/footprint-grid.js';
import { fmtPrice } from '../../util.js';
import { group, depthRows, flowRows } from './rows.js';
import { palette, names } from './settings.js';

const signed = v => (v > 0 ? '+' : '') + volume(v, true);

export function paint(dom, x, W, H) {
  const { sym, s, profile, full, scale } = dom;
  const c = palette(s), step = s.step, h = s.height, head = 27;
  const fill = (color, left, top, width, height, opacity = 1) => {
    x.globalAlpha = opacity;
    x.fillStyle = color; x.fillRect(left, top, width, height);
    x.globalAlpha = 1;
  };
  fill(c.background, 0, 0, W, H);
  const best = sym.book?.bids?.[0]?.[0] ?? sym.book?.asks?.[0]?.[0];
  const last = sym.lastPrice == null ? best : Math.round(sym.lastPrice / sym.tick);
  x.textAlign = 'center'; x.textBaseline = 'middle';
  if (last == null) {
    x.font = font(12); x.fillStyle = c.muted; x.fillText('Waiting for price…', W / 2, 40);
    return;
  }
  const center = dom.center = group(dom.lock ?? last, step);
  const depth = depthRows(sym.book, step);
  const flow = flowRows(dom.flow, step, s.window, scale);
  const reloads = new Set();
  if (s.reload) for (const event of dom.events.values()) reloads.add(group(event.pt, step));
  const columns = dom.columns();
  const detailed = s.detail && columns.includes('flow');
  const labels = { volume: dom.anchor ? 'From now' : 'Volume', recent: 'Recent', pair: 'Buy / Sell',
    delta: s.delta === 'Cumulative' ? 'Σ Δ' : s.delta === 'Row %' ? 'Δ %' : 'Delta',
    count: 'Orders', flow: (detailed ? '+ / − / Δ ' : 'P/S ') + s.window / 1000 + 's' };
  const weights = columns.map(k => k === 'price' ? 1.65 : k === 'pair' ? 1.75 : k === 'flow' && detailed ? 2.5 : 1);
  const unit = W / weights.reduce((a, b) => a + b);
  let offset = 0;
  const cells = columns.map((key, i) => {
    const left = offset, width = weights[i] * unit;
    offset += width;
    x.font = font(10, 600); x.fillStyle = c.muted;
    x.fillText((labels[key] || names[key]).toUpperCase(), left + width / 2, head / 2, width - 4);
    return { key, left, width };
  });
  fill(c.grid, 0, head - 1, W, 1);
  const n = Math.floor((H - head) / h);
  dom.top = center + Math.floor(n / 2) * step;
  const now = Date.now();
  for (let i = 0; i < n; i++) {
    const pt = dom.top - i * step, y = head + i * h;
    const current = group(last, step) === pt;
    if (current) fill(c.last, 0, y, W, h);
    const row = profile?.levels.get(pt), book = depth.levels.get(pt), change = flow.get(pt);
    const session = full?.levels.get(pt);
    for (const { key, left, width } of cells) {
      const mid = left + width / 2;
      const text = (value, color = c.text, bold = false, at = mid, max = width - 5) => {
        x.font = font(Math.min(h - 4, current && key === 'price' ? 15 : 12), bold ? 700 : 450);
        x.fillStyle = color; x.fillText(String(value), at, y + h / 2, Math.max(1, max));
      };
      const bar = (fraction, color, alpha, right = false) => {
        const size = (width - 4) * fraction;
        fill(color, right ? left + width - size - 2 : left + 2, y + 1, size, h - 2, alpha);
      };
      if (key === 'price') {
        text(fmtPrice(pt * sym.tick, sym.meta.decimals), c.text, current, mid, width - 18);
        if (reloads.has(pt)) text('R', c.reload, true, left + 6, 9);
        if (session?.single) text('•', c.single, true, left + width - 5, 8);
      } else if (key === 'bids' || key === 'asks') {
        if (!book?.[key]) continue;
        const ratio = book[key] / depth.peak;
        const big = book[key + 'Max'] >= s.lot;
        bar(ratio, big ? c.lot : key === 'bids' ? c.bid : c.ask, Math.min(.72, .12 + ratio * s.sensitivity / 240), key === 'bids');
        text(volume(book[key], true), c.text, big);
      } else if (key === 'count' && book?.count != null) {
        text(book.count);
      } else if (key === 'flow' && change) {
        const prefix = detailed ? '+' + volume(change.added) + ' / −' + volume(change.pulled) + ' / ' : '';
        text(prefix + signed(change.net), change.net ? change.net > 0 ? c.buy : c.sell : c.muted);
      } else if (key === 'recent') {
        const trade = dom.recent.get(pt);
        if (!trade) continue;
        x.globalAlpha = Math.max(0, 1 - (now - trade.time) / 5000);
        text(volume(trade.size, true), trade.side > 0 ? c.buy : c.sell, trade.size >= s.lot);
        x.globalAlpha = 1;
      } else if (key === 'volume') {
        if (row) {
          const poc = profile.poc === pt;
          bar(row.volume / Math.max(profile.peak, s.outline ? full?.peak || 0 : 0), poc ? c.poc : c.area, poc ? .55 : row.valueArea ? .32 : .1);
          text(volume(row.volume), c.text, poc);
          if (row.volume >= s.large) text('◆', c.large, true, left + 5, 7);
        }
        if (s.outline && session) {
          const edge = p => left + 2 + (width - 4) * (full.levels.get(p)?.volume || 0) / full.peak;
          const a = edge(pt), b = edge(pt + step);
          fill(c.outline, a, y, 1, h);
          fill(c.outline, Math.min(a, b), y, Math.abs(a - b), 1);
          if (!full.levels.has(pt - step)) fill(c.outline, left + 2, y + h - 1, a - left - 2, 1);
        }
      } else if (key === 'delta' && row) {
        const d = s.delta === 'Cumulative' ? row.running : s.delta === 'Row' ? row.delta : Math.round(row.delta * 100 / row.volume);
        text(signed(d) + (s.delta === 'Row %' ? '%' : ''), d >= 0 ? c.buy : c.sell);
      } else if (row && ['pair', 'buy', 'sell'].includes(key)) {
        const paired = key === 'pair', w = paired ? width / 2 : width;
        for (const side of paired ? ['buy', 'sell'] : [key]) {
          if (!row[side]) continue;
          const start = left + (paired && side === 'sell' ? w : 0);
          const mark = row.imbalance[side];
          fill(c[side], start + 1, y + 2, (w - 2) * row[side] / profile.peak, h - 4, .18);
          text(volume(row[side]), c[side], mark, start + w / 2, w - 4);
          if (mark) fill(c.imbalance, start + 3, y + h - 2, w - 6, 1);
        }
      }
    }
  }
}
