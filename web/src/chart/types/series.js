// Time-based price types beyond the classic candles, bars, line and area (those stay in chart.js).
import { T } from '../theme.js';

/** Candle width by volume: the busiest bar in view gets the full width, never under `min`. */
export const volumeWidth = (v, max, full, min) => max > 0 && Number.isFinite(v) ? Math.max(min, full * v / max) : full;
/** Where the baseline sits: the chosen price, else the middle of the pane. */
export const baselinePrice = (opt, middle) => Number.isFinite(opt) ? opt : middle;

const path = (ctx, ch, p, a, b, get) => { ctx.beginPath(); for (let i = a; i <= b; i++) { const x = ch.xAt(i), y = ch.y(p, get(ch.bars[i])); if (i === a) ctx.moveTo(x, y); else ctx.lineTo(x, y); } };
const close = b => b.c;
const stroke = (ctx, color, width = 1.5) => { ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.stroke(); };
const wash = (ctx, color, opacity) => { ctx.save(); ctx.globalAlpha = opacity; ctx.fillStyle = color; ctx.fill(); ctx.restore(); };

function paint(ctx, ch, a, b, add) {
  const up = new Path2D(), down = new Path2D();
  for (let i = a; i <= b; i++) { const x = ch.bars[i]; add(x, i, x.c >= x.o ? up : down); }
  ctx.fillStyle = T.up; ctx.fill(up); ctx.fillStyle = T.down; ctx.fill(down);
}

function volumeCandles(ch, ctx, p, a, b) {
  let max = 0;
  for (let i = a; i <= b; i++) if (ch.bars[i].v > max) max = ch.bars[i].v;
  const one = 1 / ch.dpr, wick = ch.spacing < 2 ? one : Math.max(one, Math.round(ch.dpr) / ch.dpr), full = Math.max(1, ch.spacing * 0.94);
  paint(ctx, ch, a, b, (x, i, out) => {
    const xc = ch.snap(ch.xAt(i)), w = volumeWidth(x.v, max, full, wick), y1 = ch.y(p, x.h), y2 = ch.y(p, x.l), o = ch.y(p, x.o), c = ch.y(p, x.c);
    const top = ch.snap(Math.min(y1, y2)), h = Math.max(one, ch.snap(Math.max(y1, y2)) - top);
    out.rect(xc - wick / 2, top, wick, h);
    out.rect(xc - w / 2, ch.snap(Math.min(o, c)), w, Math.max(one, ch.snap(Math.max(o, c)) - ch.snap(Math.min(o, c))));
  });
}
function columns(ch, ctx, p, a, b) {
  const w = ch.barWidth(), base = p.flip ? p.top : p.top + p.h;
  const up = new Path2D(), down = new Path2D();
  for (let i = a; i <= b; i++) {
    const x = ch.bars[i], prev = i ? ch.bars[i - 1].c : x.o, y = ch.snap(ch.y(p, x.c)), xl = ch.snap(ch.xAt(i) - w / 2);
    (x.c >= prev ? up : down).rect(xl, Math.min(y, base), Math.max(1 / ch.dpr, w), Math.abs(base - y));
  }
  ctx.fillStyle = T.up; ctx.fill(up); ctx.fillStyle = T.down; ctx.fill(down);
}
function highLowBars(ch, ctx, p, a, b) {
  const w = ch.barWidth(), one = 1 / ch.dpr;
  paint(ctx, ch, a, b, (x, i, out) => {
    const y1 = ch.snap(ch.y(p, x.h)), y2 = ch.snap(ch.y(p, x.l));
    out.rect(ch.snap(ch.xAt(i) - w / 2), Math.min(y1, y2), Math.max(one, w), Math.max(one, Math.abs(y2 - y1)));
  });
}
function markers(ch, ctx, p, a, b) {
  path(ctx, ch, p, a, b, close); stroke(ctx, T.accent);
  // dots would run together below this width
  if (ch.spacing < 5) return;
  const r = Math.min(3.5, ch.spacing * 0.28);
  ctx.beginPath();
  for (let i = a; i <= b; i++) { const x = ch.xAt(i), y = ch.y(p, ch.bars[i].c); ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, Math.PI * 2); }
  ctx.fillStyle = T.accent; ctx.fill();
}
function stepLine(ch, ctx, p, a, b) {
  const half = ch.spacing / 2;
  ctx.beginPath();
  for (let i = a; i <= b; i++) { const x = ch.xAt(i), y = ch.y(p, ch.bars[i].c); if (i === a) ctx.moveTo(x - half, y); else ctx.lineTo(x - half, y); ctx.lineTo(x + half, y); }
  stroke(ctx, T.accent);
}
function hlcArea(ch, ctx, p, a, b) {
  const between = (g1, g2, color) => {
    path(ctx, ch, p, a, b, g1);
    for (let i = b; i >= a; i--) ctx.lineTo(ch.xAt(i), ch.y(p, g2(ch.bars[i])));
    ctx.closePath(); wash(ctx, color, 0.16);
  };
  between(x => x.h, close, T.up); between(close, x => x.l, T.down);
  path(ctx, ch, p, a, b, x => x.h); stroke(ctx, T.up, 1);
  path(ctx, ch, p, a, b, x => x.l); stroke(ctx, T.down, 1);
  path(ctx, ch, p, a, b, close); stroke(ctx, T.accent);
}
function baseline(ch, ctx, p, a, b) {
  const price = baselinePrice(ch.s.typeOpts?.baseline, ch.vAtY(p, p.top + p.h / 2)), y0 = ch.y(p, price), W = ch.plotW;
  for (const above of [true, false]) {
    const color = above ? T.up : T.down, topSide = above !== !!p.flip;
    ctx.save(); ctx.beginPath();
    if (topSide) ctx.rect(0, p.top, W, Math.max(0, y0 - p.top)); else ctx.rect(0, y0, W, Math.max(0, p.top + p.h - y0));
    ctx.clip();
    path(ctx, ch, p, a, b, close);
    ctx.save(); ctx.lineTo(ch.xAt(b), y0); ctx.lineTo(ch.xAt(a), y0); ctx.closePath(); wash(ctx, color, 0.2); ctx.restore();
    path(ctx, ch, p, a, b, close); stroke(ctx, color);
    ctx.restore();
  }
  ctx.strokeStyle = T.axisDim; ctx.lineWidth = 1; ctx.setLineDash([4, 4]);
  ctx.beginPath(); ctx.moveTo(0, Math.round(y0) + 0.5); ctx.lineTo(W, Math.round(y0) + 0.5); ctx.stroke(); ctx.setLineDash([]);
}

export const SERIES = { volcandles: volumeCandles, columns, highlow: highLowBars, linemarkers: markers, stepline: stepLine, hlcarea: hlcArea, baseline, hidden() {} };
