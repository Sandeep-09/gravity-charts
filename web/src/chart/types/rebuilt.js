// Draws line break, Kagi and point and figure on the chart's own time axis: each line or column covers the bars that
// made it. Indicators, drawings and the crosshair keep working on real bars, and widths therefore vary.
import { T } from '../theme.js';
import { closedCount, lineBreak, kagi, pointFigure, niceSize, averageRange } from './builders.js';

const positive = v => Number.isFinite(+v) && +v > 0 ? +v : null;

/** Settings in use: typed sizes, or round ones from the average range of the last 14 closed bars. */
export function rebuiltOptions(type, opts, bars, end, tick) {
  const o = opts || {}, auto = part => niceSize(averageRange(bars, end) * part, tick);
  if (type === 'linebreak') return { lines: positive(o.lines) || 3 };
  if (type === 'kagi') return { reversal: positive(o.reversal) || auto(1) };
  return { box: positive(o.box) || auto(0.5), reversal: positive(o.boxes) || 3, method: o.pnfMethod === 'hl' ? 'hl' : 'close' };
}

export function rebuilt(ch, type) {
  const bars = ch.bars, end = closedCount(bars, ch.s.tf, ch.s.root, Date.now() + (ch.app?.clockSkew || 0));
  const last = bars[end - 1], c = ch._rebuilt;
  if (c && c.type === type && c.bars === bars && c.end === end && c.first === bars[0] && c.last === last && c.h === last?.h && c.l === last?.l && c.opts === ch.s.typeOpts) return c;
  const o = rebuiltOptions(type, ch.s.typeOpts, bars, end, ch.tick);
  const items = (type === 'linebreak' ? lineBreak : type === 'kagi' ? kagi : pointFigure)(bars, { ...o, end });
  return ch._rebuilt = { type, bars, end, first: bars[0], last, h: last?.h, l: last?.l, opts: ch.s.typeOpts, o, items };
}

const shown = (ch, x0, x1) => x1 >= 0 && x0 <= ch.plotW;

function drawLineBreak(ch, ctx, p, { items }) {
  const half = ch.spacing / 2, gap = ch.spacing > 4 ? 1 : 0, one = 1 / ch.dpr;
  for (const l of items) {
    const x0 = ch.snap(ch.xAt(l.i0) - half + gap), x1 = ch.snap(ch.xAt(l.i) + half);
    if (!shown(ch, x0, x1)) continue;
    const y1 = ch.y(p, l.o), y2 = ch.y(p, l.c);
    ctx.fillStyle = l.up ? T.up : T.down;
    ctx.fillRect(x0, Math.min(y1, y2), Math.max(one, x1 - x0), Math.max(one, Math.abs(y2 - y1)));
  }
}
function drawKagi(ch, ctx, p, { items }) {
  const seg = (x0, y0, x1, y1, thick) => {
    ctx.strokeStyle = thick ? T.up : T.down; ctx.lineWidth = thick ? 3 : 1.25; ctx.lineCap = 'square';
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
  };
  ctx.save();
  items.forEach((l, k) => {
    const x = ch.xAt(l.i), next = items[k + 1], nx = next ? ch.xAt(next.i) : x;
    if (!shown(ch, x, nx)) return;
    for (const s of l.parts) seg(x, ch.y(p, s.from), x, ch.y(p, s.to), s.thick);
    if (next) seg(x, ch.y(p, l.to), nx, ch.y(p, l.to), l.parts.at(-1).thick);
  });
  ctx.restore();
}
function drawPnf(ch, ctx, p, { items, o, end }) {
  const half = ch.spacing / 2;
  ctx.save(); ctx.lineWidth = 1.25; ctx.lineCap = 'round';
  items.forEach((c, k) => {
    const x0 = ch.xAt(k ? c.i0 : 0) - half, x1 = ch.xAt((items[k + 1]?.i0 ?? end) - 1) + half;
    if (!shown(ch, x0, x1)) return;
    const boxH = Math.abs(ch.y(p, c.lo * o.box) - ch.y(p, (c.lo + 1) * o.box));
    const w = Math.min(x1 - x0, Math.max(boxH, 3)) , xc = (x0 + x1) / 2;
    ctx.strokeStyle = ctx.fillStyle = c.up ? T.up : T.down;
    // a box is centred on its price
    if (Math.min(w, boxH) < 5) {
      const a = ch.y(p, (c.hi + 0.5) * o.box), b = ch.y(p, (c.lo - 0.5) * o.box);
      ctx.fillRect(xc - Math.max(1, w * 0.8) / 2, Math.min(a, b), Math.max(1, w * 0.8), Math.abs(b - a));
      return;
    }
    const rx = w / 2 - 1.5, ry = boxH / 2 - 1.5;
    ctx.beginPath();
    for (let n = c.lo; n <= c.hi; n++) {
      const y = ch.y(p, n * o.box);
      if (y < p.top - boxH || y > p.top + p.h + boxH) continue;
      if (c.up) { ctx.moveTo(xc - rx, y - ry); ctx.lineTo(xc + rx, y + ry); ctx.moveTo(xc + rx, y - ry); ctx.lineTo(xc - rx, y + ry); }
      else { ctx.moveTo(xc + rx, y); ctx.ellipse(xc, y, rx, ry, 0, 0, Math.PI * 2); }
    }
    ctx.stroke();
  });
  ctx.restore();
}
const DRAW = { linebreak: drawLineBreak, kagi: drawKagi, pnf: drawPnf };
export const REBUILT = Object.fromEntries(Object.keys(DRAW).map(type => [type, (ch, ctx, p) => DRAW[type](ch, ctx, p, rebuilt(ch, type))]));
