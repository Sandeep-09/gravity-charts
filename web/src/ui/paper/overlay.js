// Paper orders and positions on the price chart. The chart passes itself in; lines can be dragged and cancelled.
import { T, font } from '../../chart/theme.js';
import { money, orderName, orderPrice, price as priceText, sideName } from './format.js';

const HIT = 5, BOX = 16;

export function chartLines(engine, root) {
  const i = engine.instrument(root), out = [];
  if (!i) return out;
  for (const o of engine.working(root)) {
    const at = orderPrice(o);
    if (at) out.push({ id: o.id, price: at, field: o.stop && !o.triggeredAt ? 'stop' : 'limit', color: o.role === 'stop' ? 'warn' : o.role === 'target' ? 'line3' : o.side === 'buy' ? 'up' : 'down', dash: true,
      text: `Paper ${o.role ? orderName(o) : `${sideName(o.side)} ${orderName(o).toLowerCase()}`} ${o.qty - o.filled}` });
  }
  const p = engine.position(root);
  if (p) {
    const pnl = engine.summary(i.currency).positions.find(x => x.root === root)?.pnl;
    out.push({ id: null, price: p.avg, color: p.qty > 0 ? 'up' : 'down', dash: false, text: `Paper ${p.qty > 0 ? 'long' : 'short'} ${Math.abs(p.qty)}  ${money(pnl, i.currency, { signed: true })}` });
  }
  return out;
}

export function hitLine(lines, p, { plotW, yOf }) {
  if (p.x < 0 || p.x > plotW) return null;
  let best = null;
  for (const line of lines) {
    if (!line.id) continue;
    const y = yOf(line.price), d = Math.abs(p.y - y);
    if (p.x >= plotW - BOX - 6 && p.x <= plotW - 4 && d <= BOX / 2) return { line, part: 'cancel' };
    if (d <= HIT && (!best || d < best.d)) best = { line, part: 'line', d };
  }
  return best;
}

export class PaperOverlay {
  constructor(paper, redraw) { this.paper = paper; this.drag = null; this.offs = [paper.on('change', redraw), paper.on('tick', redraw)]; }
  destroy() { for (const off of this.offs) off(); }
  view(chart) { return { plotW: chart.plotW, yOf: v => chart.y(chart.panes[0], v) }; }
  hit(chart, p) { const pane = chart.panes[0]; return this.paper.canTrade && pane && p.y >= pane.top && p.y < pane.top + pane.h ? hitLine(chartLines(this.paper.engine, chart.s.root), p, this.view(chart)) : null; }

  draw(chart, ctx, pane) {
    const lines = chartLines(this.paper.engine, chart.s.root), d = this.paper.engine.instrument(chart.s.root)?.decimals ?? 2;
    if (!lines.length) return;
    ctx.save(); ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.font = font(10.5, 600);
    for (const l of lines) {
      const at = this.drag?.id === l.id && this.drag ? this.drag.price : l.price, y = Math.round(chart.y(pane, at)) + 0.5;
      if (y < pane.top + 1 || y > pane.top + pane.h - 1) continue;
      ctx.strokeStyle = T[l.color]; ctx.lineWidth = l.dash ? 1 : 1.5; ctx.setLineDash(l.dash ? [5, 4] : []);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(chart.plotW, y); ctx.stroke(); ctx.setLineDash([]);
      const text = `${l.text}  ${priceText(at, d)}`, w = ctx.measureText(text).width + 12, right = chart.plotW - (l.id ? BOX + 8 : 6), x = Math.max(2, right - w);
      ctx.fillStyle = T.tooltip; ctx.fillRect(x, y - 8, w, 16); ctx.strokeRect(x + 0.5, y - 8, w - 1, 16);
      ctx.fillStyle = T.text; ctx.fillText(text, x + 6, y + 0.5);
      if (!l.id) continue;
      const c = chart.plotW - BOX / 2 - 4;
      ctx.fillStyle = T.tooltip; ctx.fillRect(c - 8, y - 8, 16, 16); ctx.strokeRect(c - 7.5, y - 8, 15, 16);
      ctx.strokeStyle = T.text; ctx.beginPath(); ctx.moveTo(c - 3, y - 3); ctx.lineTo(c + 3, y + 3); ctx.moveTo(c + 3, y - 3); ctx.lineTo(c - 3, y + 3); ctx.stroke();
    }
    ctx.restore();
  }
  cursor(chart, p) { const h = this.hit(chart, p); return h ? (h.part === 'cancel' ? 'pointer' : 'ns-resize') : null; }
  /** Each handler returns true when it used the event, so the chart must not pan or draw as well. */
  onDown(chart, p) {
    const h = this.hit(chart, p);
    if (!h) return false;
    if (h.part === 'cancel') this.paper.cancel(h.line.id);
    else this.drag = { id: h.line.id, field: h.line.field, from: h.line.price, price: h.line.price };
    return true;
  }
  onMove(chart, p) {
    if (!this.drag) return false;
    const { tick } = this.paper.engine.instrument(chart.s.root);
    this.drag.price = Math.round(chart.vAtY(chart.panes[0], p.y) / tick) * tick;
    chart.invalidate();
    return true;
  }
  /** The order moves once, on release. Escape or a refused price puts the line back. */
  onUp(chart, cancelled = false) {
    const d = this.drag; this.drag = null;
    if (!d) return false;
    if (!cancelled && Math.abs(d.price - d.from) > 1e-9) { const r = this.paper.modify(d.id, { [d.field]: d.price }); if (!r.ok) this.paper.notify('error', r.reason); }
    chart.invalidate();
    return true;
  }
}
