import { T, font } from '../theme.js';
import { radius, largeMarks } from './model.js';

const color = side => side === 1 ? T.up : T.down;
const sideName = side => side === 1 ? 'Bid' : 'Ask';

export function drawDepth(ctx, view, columns) {
  const { x, y, from, to } = view;
  ctx.save();
  for (const c of columns.values()) {
    if (c.gap || c.t > to || c.t + 1000 <= from) continue;
    const left = x(c.t), width = x(c.t + 1000) - left;
    if (width <= 0) continue;
    for (const side of [1, -1]) {
      ctx.fillStyle = color(side);
      for (const [pt, size] of (side === 1 ? c.b : c.a) || []) {
        if (size <= 0) continue;
        ctx.globalAlpha = Math.min(.72, Math.sqrt(size) / 24);
        const top = y(pt + .5);
        ctx.fillRect(left, top, width, Math.max(1, y(pt - .5) - top));
      }
    }
  }
  ctx.restore();
}

function line(ctx, x, y, end, bottom = y) {
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(end, bottom);
  ctx.stroke();
}

function symbol(ctx, type, x, y, r) {
  ctx.beginPath();
  if (type === 'pulled') {
    line(ctx, x-r, y-r, x+r, y+r);
    line(ctx, x-r, y+r, x+r, y-r);
  } else if (type === 'traded') ctx.fillRect(x-r, y-r, 2*r, 2*r);
  else if (type === 'moved') {
    ctx.moveTo(x, y-r); ctx.lineTo(x+r, y); ctx.lineTo(x, y+r); ctx.lineTo(x-r, y); ctx.fill();
  } else {
    ctx.arc(x, y, r, 0, 2*Math.PI);
    ctx.fillStyle = T.bg;
    ctx.fill(); ctx.stroke();
  }
}

// Paint after the host axes so current tags can extend outside the pane clip.
export function drawMarks(ctx, view, state) {
  const { x, y, price, from, to, top, height, width, axis } = view;
  const hits = [], tags = [];
  function hit(left, right, cy, r, text) {
    hits.push({ left, right, cy, r, text });
  }
  ctx.save();
  ctx.font = font(12, 600);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.save();
  ctx.beginPath(); ctx.rect(0, top, width, height); ctx.clip();
  for (const e of state.events.values()) {
    const active = state.resting.has(e.id);
    if (e.t > to || (!active && e.t2 < from)) continue;
    ctx.lineWidth = 2;
    if (e.k === 'stoprun') {
      const cx = x(e.t2), cy = y(e.pt2);
      ctx.strokeStyle = ctx.fillStyle = T.warn;
      line(ctx, x(e.t), y(e.pt), cx, cy);
      line(ctx, cx-5, cy+7*e.side, cx, cy);
      line(ctx, cx+5, cy+7*e.side, cx, cy);
      ctx.fillText('Stop run · estimate', cx+8, cy);
      hit(cx-7, cx+122, cy, 10, (e.side === 1 ? 'Buy' : 'Sell') + ' stop run estimate · ' +
        e.orders + ' orders · size ' + e.size + ' · score ' + e.conf);
      continue;
    }
    const estimate = state.estimate || e.estimate;
    const r = radius(e.size);
    const label = sideName(e.side) + (estimate ? ' level estimate' : ' order');
    for (const m of largeMarks(e, active ? Math.min(to, state.now) : null, estimate)) {
      const cx = x(m.t), cy = y(m.pt);
      ctx.fillStyle = ctx.strokeStyle = color(e.side);
      const text = label + ' ' + m.type + ' · ' + price(m.pt) + ' · size ' + e.size +
        ' · traded ' + e.traded + ' · pulled ' + e.pulled;
      if (m.end > m.t) {
        line(ctx, cx, cy, x(m.end));
        hit(cx, x(m.end), cy, 4, text);
      }
      if (estimate && m.type === 'appeared') ctx.fillText('Level · estimate', Math.max(4, cx+r+5), cy-12);
      symbol(ctx, m.type, cx, cy, r);
      hit(cx-r-3, cx+r+3, cy, r+3, text);
    }
  }
  for (const e of state.levels) {
    if (e.t > to || state.now < from) continue;
    const cy = y(e.pt), start = Math.max(0, x(e.t)), end = Math.min(width, x(state.now));
    if (cy < top || cy > top+height || end < start) continue;
    ctx.strokeStyle = ctx.fillStyle = color(e.side);
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 3]);
    line(ctx, start, cy, end);
    ctx.fillText('Strong ' + sideName(e.side).toLowerCase(), start+4, cy-10);
    const text = sideName(e.side) + ' ' + price(e.pt) + ' · ' + e.orders + ' orders · oldest ' +
      (e.oldest == null ? 'unknown' : (e.oldest / 1000).toFixed(1) + ' s') +
      ' · size ' + e.left + ' · peak ' + e.size;
    hit(start, end, cy, 16, text);
    tags.push({ e, cy, text });
  }
  ctx.restore();
  ctx.textAlign = 'center';
  // Keep adjacent tick labels readable while retaining their exact price anchors.
  tags.sort((a, b) => a.cy - b.cy);
  let previous = top - 9;
  for (const tag of tags) {
    tag.labelY = Math.max(previous + 18, tag.cy);
    previous = tag.labelY;
  }
  let next = top + height + 9;
  for (let i = tags.length - 1; i >= 0; i--) {
    const { e, cy: anchor, labelY, text } = tags[i];
    const cy = Math.min(next - 18, labelY);
    next = cy;
    if (cy < top + 9) continue;
    if (cy !== anchor) {
      ctx.strokeStyle = color(e.side);
      line(ctx, width - 8, anchor, width, cy);
    }
    ctx.fillStyle = color(e.side);
    ctx.fillRect(width, cy-9, axis, 18);
    ctx.fillStyle = T.bg;
    ctx.fillText(price(e.pt), width+axis/2, cy, axis-4);
    hit(width, width+axis, cy, 9, text);
  }
  ctx.restore();
  return hits;
}

export function tooltip(ctx, hits, chart) {
  const p = chart.mouse;
  if (!p) return;
  const h = hits.findLast(v => p.x >= v.left && p.x <= v.right && Math.abs(v.cy-p.y) <= v.r);
  if (!h) return;
  ctx.save();
  ctx.font = font(12);
  const w = Math.min(chart.W, ctx.measureText(h.text).width + 20);
  const left = Math.min(p.x+10, chart.W-w), top = Math.max(0, p.y-36);
  ctx.fillStyle = T.tooltip; ctx.fillRect(left, top, w, 26);
  ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.fillStyle = T.text;
  ctx.fillText(h.text, left+10, top+13, w-20);
  ctx.restore();
}
