// Canvas drawing for option boards, used by the indicators (chart host) and the panel. Theme colours only.
//   { kind:'strikes', rows:[{price, value}], width, levels, up, down }          bars from the right edge, on the price scale
//   { kind:'heat', columns:[{t, rows:[[price, value]]}], max, opacity, line }    time by strike, on the chart
//   { kind:'cone', t, end, mid, low, high, color }   { kind:'cloud', points:[[price, density]], bands, color }
//   { kind:'levels', levels:[{price, label, color, dash}] }
//   { kind:'graph', series:[{type:'bars'|'line', points:[[x, y]], color, down, name}], categories?, marks, format, xFormat, zero }
//   { kind:'grid', columns, rows:[{label, cells:[{text, heat}]}], up, down }     { kind:'tiles', tiles:[{label, value, note, tone}] }
import { T, font } from '../../chart/theme.js';

const PAD = 6;
const fit = (ctx, text, w) => { let s = String(text); if (ctx.measureText(s).width <= w) return s; while (s.length > 1 && ctx.measureText(s + '…').width > w) s = s.slice(0, -1); return s + '…'; };
/** Overlay boards need `ch` for time and price; the others only a rectangle. */
export function drawBoard(ch, ctx, pane, board) {
  if (!board) return;
  const w = ch.plotW, box = { x: 0, y: pane.top, w, h: pane.h };
  ctx.save(); ctx.beginPath(); ctx.rect(0, pane.top, w, pane.h); ctx.clip();
  const y = v => ch.y(pane, v);
  if (board.kind === 'strikes') strikes(ctx, box, board, y);
  else if (board.kind === 'heat') heat(ctx, box, board, y, ch);
  else if (board.kind === 'cone') cone(ctx, board, y, ch);
  else if (board.kind === 'cloud') cloud(ctx, box, board, y);
  else if (board.kind === 'marks') marks(ctx, board, y, ch);
  if (board.levels) levels(ctx, box, board.levels, y, board.kind === 'cone' || board.kind === 'cloud' ? w * 0.55 : w * 0.3); // clear of the legend, the order labels and each other
  if (board.note) note(ctx, box, board.note);
  const inner = { x: PAD, y: pane.top + 26, w: w - PAD * 2, h: pane.h - 30 };
  if (board.kind === 'graph') drawGraph(ctx, inner, board); else if (board.kind === 'grid') drawGrid(ctx, inner, board); else if (board.kind === 'tiles') drawTiles(ctx, inner, board);
  ctx.restore();
}

function strikes(ctx, box, b, y) {
  const max = Math.max(...b.rows.map(r => Math.abs(r.value)), 0) || 1, ys = b.rows.map(r => y(r.price)), gaps = ys.slice(1).map((v, i) => Math.abs(v - ys[i])).filter(g => g > 0.5).sort((a, c) => a - c);
  const h = Math.max(1, Math.min(14, (gaps[gaps.length >> 1] ?? 8) * 0.75));
  ctx.globalAlpha = b.opacity ?? 0.75;
  b.rows.forEach((r, i) => { const len = Math.abs(r.value) / max * box.w * (b.width ?? 0.2); if (!len || ys[i] < box.y - h || ys[i] > box.y + box.h + h) return; ctx.fillStyle = r.value > 0 ? b.up : b.down; ctx.fillRect(box.w - len, ys[i] - h / 2, len, h); });
  ctx.globalAlpha = 1;
}
function heat(ctx, box, b, y, ch) {
  b.columns.forEach((c, i) => {
    const x0 = Math.max(0, ch.xAtTime(c.t)), x1 = Math.min(box.w, ch.xAtTime(b.columns[i + 1]?.t ?? c.t + 300000)); if (x1 <= 0 || x0 >= box.w || x1 <= x0) return;
    c.rows.forEach(([price, value], k) => {
      if (value == null) return;
      const gap = Math.min(k ? price - c.rows[k - 1][0] : Infinity, k + 1 < c.rows.length ? c.rows[k + 1][0] - price : Infinity), half = Number.isFinite(gap) ? gap / 2 : 0, top = y(price + half), h = Math.max(2, y(price - half) - top);
      ctx.globalAlpha = Math.min(1, Math.sqrt(Math.abs(value) / b.max)) * b.opacity; ctx.fillStyle = value > 0 ? b.up : b.down; ctx.fillRect(x0, top, x1 - x0 + 0.5, h);
    });
  });
  ctx.globalAlpha = 1;
  if (b.line?.length) { ctx.strokeStyle = T.text; ctx.lineWidth = 1.25; ctx.beginPath(); b.line.forEach(([t, v], i) => (i ? ctx.lineTo(ch.xAtTime(t), y(v)) : ctx.moveTo(ch.xAtTime(t), y(v)))); ctx.stroke(); }
}
function cone(ctx, b, y, ch) {
  const x0 = ch.xAtTime(b.t), x1 = Math.max(x0 + 40, Math.min(ch.plotW, ch.xAtTime(b.end))), n = 24;
  ctx.fillStyle = b.color; ctx.globalAlpha = 0.14; ctx.beginPath();
  for (let i = 0; i <= n; i++) ctx.lineTo(x0 + (x1 - x0) * i / n, y(b.mid + (b.high - b.mid) * Math.sqrt(i / n)));
  for (let i = n; i >= 0; i--) ctx.lineTo(x0 + (x1 - x0) * i / n, y(b.mid + (b.low - b.mid) * Math.sqrt(i / n)));
  ctx.fill(); ctx.globalAlpha = 1;
}
function cloud(ctx, box, b, y) {
  const max = Math.max(...b.points.map(p => p[1])) || 1, len = box.w * b.width;
  ctx.fillStyle = b.color; ctx.globalAlpha = 0.22; ctx.beginPath(); ctx.moveTo(box.w, y(b.points[0][0])); for (const [p, d] of b.points) ctx.lineTo(box.w - d / max * len, y(p)); ctx.lineTo(box.w, y(b.points.at(-1)[0])); ctx.fill(); ctx.globalAlpha = 1;
}
function marks(ctx, b, y, ch) {
  const max = Math.max(...b.marks.map(m => m.size)) || 1;
  for (const m of b.marks) { const x = ch.xAtTime(m.t) + ch.spacing / 2, r = 3 + 6 * Math.sqrt(m.size / max); if (x < -r || x > ch.plotW + r) continue; ctx.globalAlpha = 0.65; ctx.fillStyle = m.color; ctx.beginPath(); ctx.arc(x, y(m.price), r, 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = 1; ctx.strokeStyle = T.text; ctx.lineWidth = 0.75; ctx.stroke(); }
}
function levels(ctx, box, list, y, x) {
  ctx.font = font(10.5, 600); ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; const used = [];
  const seen = list.map(l => ({ ...l, at: y(l.price) })).filter(l => l.at >= box.y && l.at <= box.y + box.h).sort((a, b) => a.at - b.at);
  for (const l of seen) {
    const at = l.at; ctx.strokeStyle = l.color; ctx.lineWidth = 1; ctx.setLineDash(l.dash === false ? [] : [5, 4]); ctx.beginPath(); ctx.moveTo(0, Math.round(at) + 0.5); ctx.lineTo(box.w, Math.round(at) + 0.5); ctx.stroke(); ctx.setLineDash([]);
  }
  for (const l of seen) {
    let ty = l.at; while (used.some(u => Math.abs(u - ty) < 15)) ty += 15; if (ty > box.y + box.h - 8) continue; used.push(ty);
    const w = ctx.measureText(l.label).width + 10; ctx.fillStyle = T.tooltip; ctx.fillRect(x, ty - 7.5, w, 15); ctx.fillStyle = l.color; ctx.fillRect(x, ty - 7.5, 2, 15); ctx.fillStyle = T.text; ctx.fillText(l.label, x + 6, ty + 0.5);
  }
}
function note(ctx, box, text) { ctx.font = font(10.5); ctx.textAlign = 'left'; ctx.textBaseline = 'bottom'; const s = fit(ctx, text, box.w * 0.7), w = ctx.measureText(s).width; ctx.fillStyle = T.tooltip; ctx.fillRect(6, box.y + box.h - 20, w + 10, 16); ctx.fillStyle = T.text2; ctx.fillText(s, 11, box.y + box.h - 6); }

const nice = (lo, hi, n) => { const raw = (hi - lo) / Math.max(1, n), p = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].find(k => k * p >= raw) * p, out = []; for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(Math.abs(v) < step * 1e-6 ? 0 : v); return out; };
/** Bars and lines over strikes, expiries or days. Returns the x and y scales for hover. */
export function drawGraph(ctx, r, b) {
  const points = b.series.flatMap(s => s.points).filter(p => p[1] != null); if (!points.length || r.w < 60 || r.h < 30) return null;
  const f = b.format || String, legend = b.series.length > 1 ? 16 : 0, left = r.x + 54, right = r.x + r.w - 6, top = r.y + 4 + legend, bottom = r.y + r.h - 18;
  let lo = Math.min(...points.map(p => p[1])), hi = Math.max(...points.map(p => p[1])); if (b.zero !== false) { lo = Math.min(0, lo); hi = Math.max(0, hi); } if (lo === hi) { lo -= Math.abs(lo) * 0.1 || 1; hi += Math.abs(hi) * 0.1 || 1; }
  const xs = [...new Set(points.map(p => p[0]))].sort((a, c) => a - c), n = b.categories?.length, x0 = n ? -0.5 : xs[0], x1 = n ? n - 0.5 : xs.at(-1), sx = v => left + (x1 === x0 ? 0.5 : (v - x0) / (x1 - x0)) * (right - left), sy = v => bottom - (v - lo) / (hi - lo) * (bottom - top);
  ctx.font = font(10); ctx.textBaseline = 'middle'; ctx.lineWidth = 1;
  for (const v of nice(lo, hi, Math.max(2, Math.floor((bottom - top) / 34)))) { ctx.strokeStyle = v === 0 ? T.zero : T.border; ctx.beginPath(); ctx.moveTo(left, Math.round(sy(v)) + 0.5); ctx.lineTo(right, Math.round(sy(v)) + 0.5); ctx.stroke(); ctx.fillStyle = T.text2; ctx.textAlign = 'right'; ctx.fillText(f(v), left - 6, sy(v)); }
  ctx.textAlign = 'center'; ctx.fillStyle = T.text2;
  if (n) { const every = Math.ceil(n / Math.max(1, Math.floor((right - left) / 52))); b.categories.forEach((c, i) => { if (i % every === 0) ctx.fillText(c, sx(i), bottom + 10); }); } else if (x1 > x0) for (const v of nice(x0, x1, Math.max(2, Math.floor((right - left) / 80)))) ctx.fillText((b.xFormat || String)(v), sx(v), bottom + 10);
  const bars = b.series.filter(s => s.type === 'bars'), gap = n ? (right - left) / n : (() => { const px = xs.map(sx), g = px.slice(1).map((v, i) => v - px[i]).sort((a, c) => a - c); return g[g.length >> 1] ?? 20; })(), bw = Math.max(1, Math.min(28, gap * 0.72) / Math.max(1, b.stacked ? 1 : bars.length));
  for (const s of b.series) {
    if (s.type === 'bars') { const k = b.stacked ? 0 : bars.indexOf(s) - (bars.length - 1) / 2; for (const [x, v] of s.points) if (v != null) { ctx.fillStyle = v < 0 ? s.down || s.color : s.color; ctx.fillRect(sx(x) + k * bw - bw / 2, Math.min(sy(v), sy(Math.max(lo, Math.min(hi, 0)))), Math.max(1, bw - 1), Math.max(1, Math.abs(sy(v) - sy(Math.max(lo, Math.min(hi, 0)))))); } }
    else { ctx.strokeStyle = s.color; ctx.lineWidth = 1.75; ctx.beginPath(); let on = false; for (const [x, v] of s.points) { if (v == null) { on = false; continue; } if (on) ctx.lineTo(sx(x), sy(v)); else ctx.moveTo(sx(x), sy(v)); on = true; } ctx.stroke(); if (s.points.length < 14) for (const [x, v] of s.points) if (v != null) { ctx.fillStyle = s.color; ctx.beginPath(); ctx.arc(sx(x), sy(v), 2.5, 0, 7); ctx.fill(); } }
  }
  ctx.font = font(10, 600); ctx.textAlign = 'left'; const placed = [];
  for (const m of b.marks || []) { if (m.x == null || m.x < x0 || m.x > x1) continue; const x = Math.round(sx(m.x)) + 0.5, w = ctx.measureText(m.label).width, tx = Math.min(x + 4, right - w); let ty = top + 6; while (placed.some(p => Math.abs(p[1] - ty) < 12 && tx < p[0] + p[2] + 6 && tx + w > p[0] - 6)) ty += 13; placed.push([tx, ty, w]); ctx.strokeStyle = m.color || T.text; ctx.lineWidth = 1; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = T.text; ctx.fillText(m.label, tx, ty); }
  if (legend) { let x = left; ctx.font = font(10.5); for (const s of b.series) { ctx.fillStyle = s.color; ctx.fillRect(x, r.y + 6, 8, 8); ctx.fillStyle = T.text2; ctx.fillText(s.name, x + 12, r.y + 10.5); x += ctx.measureText(s.name).width + 28; } }
  return { sx, sy, left, right, top, bottom };
}
export function drawGrid(ctx, r, b) {
  const head = 18, rh = Math.max(14, Math.min(24, (r.h - head) / Math.max(1, b.rows.length))), first = b.labelWidth ?? 64, cw = (r.w - first) / Math.max(1, b.columns.length), max = Math.max(...b.rows.flatMap(x => x.cells.map(c => Math.abs(c.heat ?? 0))), 0) || 1;
  ctx.font = font(10, 600); ctx.textBaseline = 'middle'; ctx.textAlign = 'center'; ctx.fillStyle = T.text2; b.columns.forEach((c, i) => ctx.fillText(fit(ctx, c, cw - 4), r.x + first + cw * (i + 0.5), r.y + head / 2));
  b.rows.forEach((row, j) => {
    const y = r.y + head + j * rh; if (y + rh > r.y + r.h + 2) return;
    ctx.font = font(10.5, row.strong ? 700 : 500); ctx.textAlign = 'left'; ctx.fillStyle = row.strong ? T.text : T.text2; ctx.fillText(fit(ctx, row.label, first - 6), r.x, y + rh / 2);
    ctx.textAlign = 'center'; ctx.font = font(10.5);
    row.cells.forEach((c, i) => { const x = r.x + first + cw * i; if (c.heat) { ctx.globalAlpha = 0.08 + 0.42 * Math.sqrt(Math.abs(c.heat) / max); ctx.fillStyle = c.heat > 0 ? b.up : b.down; ctx.fillRect(x + 1, y + 1, cw - 2, rh - 2); ctx.globalAlpha = 1; } ctx.fillStyle = T.text; ctx.fillText(fit(ctx, c.text ?? '—', cw - 6), x + cw / 2, y + rh / 2); });
  });
}
export function drawTiles(ctx, r, b) {
  const n = b.tiles.length, cols = Math.max(1, Math.min(n, Math.floor(r.w / 170))), rows = Math.ceil(n / cols), w = r.w / cols, h = Math.min(58, r.h / rows);
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  b.tiles.forEach((t, i) => { const x = r.x + (i % cols) * w, y = r.y + Math.floor(i / cols) * h; ctx.font = font(10.5); ctx.fillStyle = T.text2; ctx.fillText(fit(ctx, t.label, w - 12), x, y + 9); ctx.font = font(15, 600); ctx.fillStyle = t.color || T.text; ctx.fillText(fit(ctx, t.value, w - 12), x, y + 27); if (t.note && h > 44) { ctx.font = font(10); ctx.fillStyle = T.text2; ctx.fillText(fit(ctx, t.note, w - 12), x, y + 43); } });
}
