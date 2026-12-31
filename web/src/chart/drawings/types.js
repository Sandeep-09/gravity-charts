// Catalogue of all drawing tools, in the order of the left toolbar groups. Every builder is pure:
// it receives anchor points in chart pixels and returns generic shapes that render.js draws and
// hit.js hit-tests. Keeping the geometry here (rather than in canvas code) makes it testable in node.
import {
  TAU, DEG, add, sub, mul, mid, lerp, dist, norm, perp, angle, clamp,
  rectFrom, circleFrom3, extendRay,
  clipLineToRect, offsetLine, signedLineDist, quadPoints, smoothPath, linearRegression,
  spiralPoints,
} from './geometry.js';
import { defaultLevels, normalizeLevels, STYLE_DEFAULT } from './levels.js';
import { isNseSymbol } from '../../util.js';
import { newId } from './id.js';

const L = (a, b, x = {}) => ({ k: 'poly', pts: [a, b], ...x });
const PG = (pts, x = {}) => ({ k: 'poly', pts, ...x });
const CL = (pts, x = {}) => ({ k: 'poly', pts, close: true, ...x });
const T = (at, text, x = {}) => ({ k: 'text', at, text: String(text), ...x });
const B = (at, text, x = {}) => ({ k: 'badge', at, text: String(text), ...x });
const D = (c, r, x = {}) => ({ k: 'dot', c, r, ...x });
const R = (a, b, x = {}) => ({ k: 'rect', ...rectFrom(a, b), ...x });
const RD = (x, y, w, h, x2 = {}) => ({ k: 'rect', x, y, w, h, ...x2 });
const E = (c, rx, ry, rot = 0, x = {}) => ({ k: 'ellipse', c, rx, ry, rot, ...x });
const AR = (a, b, x = {}) => ({ k: 'arrow', a, b, ...x });
const IMG = (a, b, x = {}) => ({ k: 'image', ...rectFrom(a, b), ...x });
const textW = (s, size) => Math.max(8, String(s).length * size * 0.58);

const def = d => ({ color: null, width: 1.5, style: 'solid', fill: null, fillAlpha: 0.12, text: '', textSize: 12, font: 'sans', align: 'left', ...d });

// price text for level labels (the manager supplies yAtPrice/priceAt)
const priceLabel = (ctx, y, dec = ctx.decimals) => ctx.priceAt ? ctx.priceAt(y).toFixed(dec) : '';

// extended segment clipped to the plot (used by extended / info / parallel lines)
function clipped(a, b, ctx) {
  const r = clipLineToRect(a, b, ctx.W, ctx.H, Math.max(ctx.W, ctx.H));
  return r ? r : [a, b];
}

// price change, ticks and bars between two anchors
export function statsText(a, b, ctx) {
  const dp = ctx.priceAt ? ctx.priceAt(b[1]) - ctx.priceAt(a[1]) : 0;
  const ticks = ctx.tick ? Math.round(dp / ctx.tick) || 0 : 0;
  const bars = ctx.barW ? Math.round((b[0] - a[0]) / ctx.barW) || 0 : 0;
  return `${dp >= 0 ? '+' : ''}${dp.toFixed(ctx.decimals)} · ${ticks > 0 ? '+' : ''}${ticks}t · ${bars} bars`;
}
// tools that can show that label when a drawing has `stats` on
export const STATS_TOOLS = new Set(['trend', 'ray', 'extendedLine', 'trendAngle', 'rect', 'ellipse']);
export const statsShape = (p, ctx) => B([(p[0][0] + p[1][0]) / 2, Math.min(p[0][1], p[1][1]) - 14], statsText(p[0], p[1], ctx), { align: 'center' });

function fibLevels(item, toolId) {
  return normalizeLevels(item.levels, toolId).filter(l => l.on !== false);
}

// horizontal fib level lines between x0..x1 with price labels at the left edge
function fibRows(item, ctx, levels, yFor, x0, x1) {
  const out = [];
  for (const l of levels) {
    const y = yFor(l.v);
    const c = l.color || item.color || undefined;
    out.push(L([x0, y], [x1, y], { color: c, width: 1 }));
    const txt = `${l.label}%  ${priceLabel(ctx, y)}`;
    out.push(T([x0 + 3, y - 3], txt, { size: 10, color: c, baseline: 'bottom' }));
  }
  return out;
}

function zigzag(pts, labels, extra = {}) {
  const out = [PG(pts, extra)];
  labels.forEach((txt, i) => { if (i < pts.length) out.push(T([pts[i][0] + 6, pts[i][1] - 8], txt, { size: 12, weight: 700 })); });
  return out;
}

function noteBox(at, text, size = 12, w = null, extra = {}) {
  const width = w || Math.min(260, textW(text, size) + 20);
  const lines = String(text).split('\n');
  const h = lines.length * (size + 5) + 12;
  return [
    RD(at[0], at[1], width, h, { fill: extra.fill ?? 'auto', fillAlpha: extra.fillAlpha ?? 0.92, round: 6, stroke: true }),
    T([at[0] + 9, at[1] + 8], text, { size, baseline: 'top' }),
  ];
}

// ------------------------------------------------------------------ group 1: lines
const lines = [
  def({ id: 'trend', name: 'Trend Line', icon: 'trending-up', anchors: 2,
    build: (p) => [L(p[0], p[1], { handles: 'ends' })] }),
  def({ id: 'ray', name: 'Ray', icon: 'move-up-right', anchors: 2,
    build: (p) => [L(p[0], extendRay(p[0], p[1], 4))] }),
  def({ id: 'infoLine', name: 'Info Line', icon: 'arrow-right', anchors: 2, build: (p, ctx) => {
    const [a, b] = clipped(p[0], p[1], ctx);
    const mx = (p[0][0] + p[1][0]) / 2, my = (p[0][1] + p[1][1]) / 2;
    return [L(a, b), B([mx, my - 14], statsText(p[0], p[1], ctx))];
  } }),
  def({ id: 'extendedLine', name: 'Extended Line', icon: 'move-horizontal', anchors: 2,
    build: (p, ctx) => { const [a, b] = clipped(p[0], p[1], ctx); return [L(a, b)]; } }),
  def({ id: 'trendAngle', name: 'Trend Angle', icon: 'gauge', anchors: 2, build: (p) => {
    const a = p[0], b = p[1];
    const ang = angle(a, b);
    const r = Math.min(56, Math.max(26, dist(a, b) * 0.5));
    const arc = [];
    // from the horizontal (pointing right) to the line
    for (let i = 0; i <= 24; i++) arc.push([a[0] + Math.cos(ang * i / 24) * r, a[1] + Math.sin(ang * i / 24) * r]);
    return [L(a, b), PG(arc), T([a[0] + Math.cos(ang / 2) * (r + 16), a[1] + Math.sin(ang / 2) * (r + 16)], (ang / DEG).toFixed(1) + '°', { size: 11, align: 'center' })];
  } }),
  def({ id: 'hline', name: 'Horizontal Line', icon: 'minus', anchors: 1, build: (p, ctx) => {
    const y = Math.round(p[0][1]) + 0.5;
    return [L([0, y], [ctx.W, y]), B([ctx.W - 4, y - 10], priceLabel(ctx, p[0][1]), { align: 'right', small: true })];
  } }),
  def({ id: 'hray', name: 'Horizontal Ray', icon: 'move-up-right', anchors: 1, build: (p, ctx) => {
    const y = Math.round(p[0][1]) + 0.5;
    return [L([p[0][0], y], [ctx.W, y]), B([ctx.W - 4, y - 10], priceLabel(ctx, p[0][1]), { align: 'right', small: true })];
  } }),
  def({ id: 'vline', name: 'Vertical Line', icon: 'git-commit-horizontal', anchors: 1, build: (p, ctx) => {
    const x = Math.round(p[0][0]) + 0.5;
    return [L([x, 0], [x, ctx.H]), T([x + 4, ctx.H - 6], ctx.timeLabel ? ctx.timeLabel(p[0][0]) : '', { size: 10, baseline: 'bottom' })];
  } }),
  def({ id: 'crossLine', name: 'Cross Line', icon: 'crosshair', anchors: 1, build: (p, ctx) => {
    const x = Math.round(p[0][0]) + 0.5, y = Math.round(p[0][1]) + 0.5;
    return [L([x, 0], [x, ctx.H]), L([0, y], [ctx.W, y]), B([ctx.W - 4, y - 10], priceLabel(ctx, p[0][1]), { align: 'right', small: true })];
  } }),
  def({ id: 'parallelLine', name: 'Parallel Line', icon: 'columns-2', anchors: 3, build: (p) => {
    const d = signedLineDist(p[2], p[0], p[1]);
    const [a, b] = offsetLine(p[0], p[1], d);
    return [L(p[0], p[1]), L(a, b), PG([p[0], a], { dash: 'dot', width: 1, opacity: 0.6 })];
  } }),
  def({ id: 'regression', name: 'Regression Trend', icon: 'activity', anchors: 2, build: (p, ctx) => {
    const lo = Math.min(p[0][0], p[1][0]), hi = Math.max(p[0][0], p[1][0]);
    const samples = (ctx.bars || []).map(b => [ctx.xAtTime(b.t), b.c]).filter(q => q[0] >= lo && q[0] <= hi);
    if (samples.length < 2) return [L(p[0], p[1], { dash: 'dot' }), T(p[0], 'Select at least two recorded candles', { size: 11 })];
    const r = linearRegression(samples);
    const yAt = (x, offset = 0) => ctx.yAtPrice(r.slope * x + r.intercept + offset);
    const out = [L([lo, yAt(lo)], [hi, yAt(hi)])];
    for (const k of [1, -1]) out.push(L([lo, yAt(lo, k * r.sd)], [hi, yAt(hi, k * r.sd)], { dash: 'dash', width: 1, opacity: 0.7 }));
    out.push(T([hi - 4, yAt(hi) - 10], 'Close regression · ±1σ', { size: 10, align: 'right' }));
    return out;
  } }),
  def({ id: 'flatChannel', name: 'Flat Top/Bottom', icon: 'chart-bar-big', anchors: 3, build: (p) => {
    const xs = p.map(q => q[0]); const x0 = Math.min(...xs), x1 = Math.max(...xs);
    const ys = p.map(q => q[1]); const top = Math.min(...ys), bot = Math.max(...ys);
    const middle = (top + bot) / 2;
    return [L([x0, top], [x1, top]), L([x0, bot], [x1, bot]), RD(x0, top, x1 - x0, bot - top, { fill: true, opacity: 0.4 }), L([x0, middle], [x1, middle], { dash: 'dot', width: 1, opacity: 0.5 })];
  } }),
  def({ id: 'disjointChannel', name: 'Disjoint Channel', icon: 'square-split-horizontal', anchors: 4, build: (p) => {
    return [L(p[0], p[1]), L(p[2], p[3]), L(mid(p[0], p[2]), mid(p[1], p[3]), { dash: 'dot', width: 1, opacity: 0.45 })];
  } }),
];

// ------------------------------------------------------------------ group 2: pitchforks
function forkShape(p, mode = 'pitchfork') {
  const [p0, p1, p2] = p;
  const m = mid(p1, p2);
  let origin = p0;
  if (mode === 'schiff') origin = mid(p0, p1);
  if (mode === 'modified') origin = mid(p0, m);
  if (mode === 'inside') origin = mid(mid(p0, p1), mid(p0, p2));
  const end = mode === 'inside' ? mid(mid(p1, p2), p1) : m;
  const medianEnd = add(end, sub(end, origin));
  const out = [L(origin, medianEnd), L(p1, add(p1, sub(end, origin))), L(p2, add(p2, sub(end, origin)))];
  if (mode === 'schiff') out.push(L(p0, m, { dash: 'dot', width: 1, opacity: 0.5 }));
  return out;
}
const pitchforks = [
  def({ id: 'pitchfork', name: 'Pitchfork', icon: 'spline', anchors: 3, build: p => forkShape(p, 'pitchfork') }),
  def({ id: 'schiffPitchfork', name: 'Schiff Pitchfork', icon: 'spline', anchors: 3, build: p => forkShape(p, 'schiff') }),
  def({ id: 'modifiedSchiff', name: 'Modified Schiff', icon: 'spline', anchors: 3, build: p => forkShape(p, 'modified') }),
  def({ id: 'insidePitchfork', name: 'Inside Pitchfork', icon: 'spline', anchors: 3, build: p => forkShape(p, 'inside') }),
  def({ id: 'pitchfan', name: 'Pitchfan', icon: 'waves', anchors: 3, build: (p) => {
    const [p0, p1, p2] = p;
    const out = [];
    for (let i = 0; i <= 6; i++) out.push(L(p0, add(p0, sub(lerp(p1, p2, i / 6), p0)), { width: i === 3 ? 1.6 : 1, opacity: i === 3 ? 1 : 0.75 }));
    return out;
  } }),
];

// ------------------------------------------------------------------ group 3: shapes
const shapes = [
  def({ id: 'rect', name: 'Rectangle', icon: 'square', anchors: 2, build: (p, ctx, item = {}) => {
    const bounds = rectFrom(p[0], p[1]);
    const left = item.extendLeft ? 0 : bounds.x;
    const right = item.extendRight ? ctx.W : bounds.x + bounds.w;
    return [RD(left, bounds.y, right - left, bounds.h, { fill: true })];
  } }),
  def({ id: 'rotatedRect', name: 'Rotated Rectangle', icon: 'move-diagonal-2', anchors: 3, build: (p) => {
    const d = signedLineDist(p[2], p[0], p[1]);
    const n = perp(norm(sub(p[1], p[0])));
    const q = [p[0][0] + n[0] * d, p[0][1] + n[1] * d];
    return [CL([p[0], p[1], add(p[1], sub(q, p[0])), q], { fill: true })];
  } }),
  def({ id: 'ellipse', name: 'Ellipse', icon: 'circle', anchors: 2, build: (p) => {
    const r = rectFrom(p[0], p[1]);
    return [E([r.x + r.w / 2, r.y + r.h / 2], r.w / 2, r.h / 2, 0, { fill: true })];
  } }),
  def({ id: 'circle', name: 'Circle', icon: 'circle-dot', anchors: 2, build: (p) => {
    const r = rectFrom(p[0], p[1]);
    const rad = Math.max(r.w, r.h) / 2;
    return [E([r.x + r.w / 2, r.y + r.h / 2], rad, rad, 0, { fill: true })];
  } }),
  def({ id: 'triangle', name: 'Triangle', icon: 'chart-no-axes-column', anchors: 3, build: p => [CL(p, { fill: true })] }),
  def({ id: 'polyline', name: 'Polyline', icon: 'chart-line', anchors: 'n', minAnchors: 2, build: p => [PG(p)] }),
  def({ id: 'path', name: 'Path', icon: 'pen-tool', anchors: 'n', minAnchors: 2, build: p => [PG(smoothPath(p, 14))] }),
  def({ id: 'arc', name: 'Arc', icon: 'circle', anchors: 3, build: (p) => {
    const c = circleFrom3(p[0], p[1], p[2]);
    if (!c) return [PG(p)];
    const a0 = angle(c.c, p[0]), a1 = angle(c.c, p[2]), am = angle(c.c, p[1]);
    let sweep = a1 - a0;
    // choose the direction that passes through the middle anchor
    const contains = (s, e) => { let d = ((am - s) % TAU + TAU) % TAU; return d <= ((e - s) % TAU + TAU) % TAU; };
    if (!contains(a0, a1)) { if (contains(a1, a0)) sweep = -(((a0 - a1) % TAU + TAU) % TAU); else sweep = a1 - a0; }
    return [{ k: 'arc', c: c.c, r: c.r, a0, a1: a0 + sweep }];
  } }),
  def({ id: 'curve', name: 'Curve', icon: 'spline', anchors: 3, build: p => [PG(quadPoints(p[0], p[1], p[2]), { smooth: true })] }),
  def({ id: 'doubleCurve', name: 'Double Curve', icon: 'waves', anchors: 4, build: (p) => {
    return [PG(quadPoints(p[0], p[1], p[2]), { smooth: true }), PG(quadPoints(p[2], p[3], p[0]), { smooth: true, opacity: 0.75 })];
  } }),
  def({ id: 'sector', name: 'Sector', icon: 'chart-area', anchors: 3, build: (p) => {
    const c = p[0], r = dist(c, p[1]);
    const a0 = angle(c, p[1]), a1 = angle(c, p[2]);
    const pts = [c];
    const sweep = ((a1 - a0 + TAU) % TAU) || TAU;
    for (let i = 0; i <= 48; i++) pts.push([c[0] + Math.cos(a0 + sweep * i / 48) * r, c[1] + Math.sin(a0 + sweep * i / 48) * r]);
    return [CL(pts, { fill: true })];
  } }),
];

// ------------------------------------------------------------------ group 4: fib / gann
const fibTools = [
  def({ id: 'fibRetracement', name: 'Fib Retracement', icon: 'layers', anchors: 2, levels: 'fib', build: (p, ctx, item) => {
    const [a, b] = p;
    const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]);
    const levels = fibLevels(item, 'fibRetracement');
    return [...fibRows(item, ctx, levels, v => a[1] + (b[1] - a[1]) * v, x0 - 6, x1 + 6), L(a, b, { dash: 'dot', width: 1, opacity: 0.6 })];
  } }),
  def({ id: 'trendFibExtension', name: 'Trend-based Fib Extension', icon: 'layers', anchors: 3, levels: 'fib', build: (p, ctx, item) => {
    const [a, b, c] = p;
    const levels = fibLevels(item, 'trendFibExtension');
    const yFor = v => c[1] + (b[1] - a[1]) * v;
    const x0 = Math.min(b[0], c[0]), x1 = ctx.W - 4;
    const out = [PG([a, b, c], { dash: 'dot', width: 1, opacity: 0.55 }), ...fibRows(item, ctx, levels, yFor, x0, x1)];
    return out;
  } }),
  def({ id: 'fibChannel', name: 'Fib Channel', icon: 'columns-2', anchors: 3, levels: 'fib', build: (p, ctx, item) => {
    const d = signedLineDist(p[2], p[0], p[1]);
    return fibLevels(item, 'fibChannel').map(l => { const [a, b] = offsetLine(p[0], p[1], d * l.v); return L(a, b, { color: l.color, width: 1 }); });
  } }),
  def({ id: 'fibCircles', name: 'Fib Circles', icon: 'circle', anchors: 2, levels: 'fib', build: (p, ctx, item) => {
    const r = dist(p[0], p[1]);
    return fibLevels(item, 'fibCircles').map(l => E(p[0], r * l.v, r * l.v, 0, { color: l.color, width: 1 }));
  } }),
  def({ id: 'speedArcs', name: 'Speed-resistance Arcs', icon: 'chart-area', anchors: 2, levels: 'fib', build: (p, ctx, item) => {
    const r = dist(p[0], p[1]), a = angle(p[0], p[1]);
    return fibLevels(item, 'speedArcs').map(l => ({ k: 'arc', c: p[0], r: r * l.v, a0: a - Math.PI / 2, a1: a + Math.PI / 2, color: l.color, width: 1 }));
  } }),
  def({ id: 'speedFan', name: 'Speed-resistance Fan', icon: 'waves', anchors: 2, levels: 'fib', build: (p, ctx, item) => {
    const r = dist(p[0], p[1]), a = angle(p[0], p[1]);
    return fibLevels(item, 'speedFan').map(l => {
      const th = a + (l.v - 0.5) * Math.PI;
      return L(p[0], [p[0][0] + Math.cos(th) * r * 1.4, p[0][1] + Math.sin(th) * r * 1.4], { color: l.color, width: 1 });
    });
  } }),
  def({ id: 'fibSpiral', name: 'Fib Spiral', icon: 'refresh-cw', anchors: 2, build: p => [PG(spiralPoints(p[0], p[1], 3, 200))] }),
  def({ id: 'fibTimeZone', name: 'Fib Time Zone', icon: 'unfold-vertical', anchors: 2, levels: 'fib', build: (p, ctx, item) => {
    const step = p[1][0] - p[0][0];
    return fibLevels(item, 'fibTimeZone').map(l => {
      const x = Math.round(p[0][0] + step * l.v) + 0.5;
      return [L([x, 0], [x, ctx.H], { color: l.color, width: 1 }), T([x + 3, 12], l.label, { size: 10, color: l.color })];
    }).flat();
  } }),
  def({ id: 'fibTime', name: 'Trend-based Fib Time', icon: 'timer', anchors: 3, levels: 'fib', build: (p, ctx, item) => {
    const step = p[1][0] - p[0][0];
    return fibLevels(item, 'fibTime').map(l => {
      const x = Math.round(p[2][0] + step * l.v) + 0.5;
      return [L([x, 0], [x, ctx.H], { color: l.color, width: 1 }), T([x + 3, 12], l.label, { size: 10, color: l.color })];
    }).flat();
  } }),
  def({ id: 'fibWedge', name: 'Fib Wedge', icon: 'square-split-horizontal', anchors: 3, levels: 'fib', build: (p, ctx, item) => {
    const out = [PG([p[0], p[1], p[2]], { dash: 'dot', width: 1, opacity: 0.5 })];
    for (const l of fibLevels(item, 'fibWedge')) out.push(L(lerp(p[0], p[1], l.v), lerp(p[0], p[2], l.v), { color: l.color, width: 1 }));
    return out;
  } }),
  def({ id: 'gannBox', name: 'Gann Box', icon: 'grid-2x2', anchors: 2, levels: 'gann', build: (p, ctx, item) => {
    const r = rectFrom(p[0], p[1]), out = [R(p[0], p[1], { fill: false })];
    for (const l of fibLevels(item, 'gannBox')) {
      const x = r.x + r.w * l.v, y = r.y + r.h * l.v;
      out.push(L([x, r.y], [x, r.y + r.h], { color: l.color, width: 1, opacity: 0.8 }));
      out.push(L([r.x, y], [r.x + r.w, y], { color: l.color, width: 1, opacity: 0.8 }));
    }
    out.push(L([r.x, r.y], [r.x + r.w, r.y + r.h], { width: 1 }));
    out.push(L([r.x + r.w, r.y], [r.x, r.y + r.h], { width: 1 }));
    return out;
  } }),
  def({ id: 'gannFan', name: 'Gann Fan', icon: 'spline', anchors: 2, levels: 'gann', build: (p, ctx, item) => {
    const r = dist(p[0], p[1]) * 1.6, out = [L(p[0], p[1], { width: 1, dash: 'dot' })];
    for (const l of fibLevels(item, 'gannFan')) {
      for (const s of [-1, 1]) {
        const th = s * l.v * DEG;
        out.push(L(p[0], [p[0][0] + Math.cos(th) * r, p[0][1] + Math.sin(th) * r], { color: l.color, width: 1, opacity: 0.85 }));
      }
    }
    return out;
  } }),
  def({ id: 'gannSquare', name: 'Gann Square', icon: 'grid-2x2', anchors: 2, levels: 'gann', build: (p) => {
    const x0 = Math.min(p[0][0], p[1][0]), y0 = Math.min(p[0][1], p[1][1]);
    const side = Math.max(Math.abs(p[1][0] - p[0][0]), Math.abs(p[1][1] - p[0][1]));
    return gannSquareShapes(x0, y0, side);
  } }),
  def({ id: 'gannSquareFixed', name: 'Gann Square Fixed', icon: 'grid-2x2', anchors: 2, levels: 'gann', build: (p) => {
    const x0 = Math.min(p[0][0], p[1][0]), y0 = Math.min(p[0][1], p[1][1]);
    const side = Math.max(40, Math.abs(p[1][1] - p[0][1]));
    return gannSquareShapes(x0, y0, side);
  } }),
];
function gannSquareShapes(x0, y0, side) {
  const out = [RD(x0, y0, side, side, { fill: false })];
  for (let i = 1; i < 8; i++) {
    const x = x0 + side * i / 8, y = y0 + side * i / 8;
    out.push(L([x, y0], [x, y0 + side], { width: 1, opacity: 0.6 }));
    out.push(L([x0, y], [x0 + side, y], { width: 1, opacity: 0.6 }));
  }
  out.push(L([x0, y0], [x0 + side, y0 + side], { width: 1 }));
  out.push(L([x0 + side, y0], [x0, y0 + side], { width: 1 }));
  out.push(E([x0 + side / 2, y0 + side / 2], side / 2, side / 2, 0, { width: 1, opacity: 0.7 }));
  out.push(E([x0 + side / 2, y0 + side / 2], side / 4, side / 4, 0, { width: 1, opacity: 0.5 }));
  return out;
}

// ------------------------------------------------------------------ group 5: patterns
const patterns = [
  def({ id: 'abcd', name: 'ABCD', icon: 'trending-up', anchors: 4, build: p => zigzag(p, ['A', 'B', 'C', 'D']) }),
  def({ id: 'xabcd', name: 'XABCD', icon: 'trending-up', anchors: 5, build: p => zigzag(p, ['X', 'A', 'B', 'C', 'D']) }),
  def({ id: 'cypher', name: 'Cypher', icon: 'spline', anchors: 5, build: (p) => {
    const out = zigzag(p, ['X', 'A', 'B', 'C', 'D']);
    const r1 = dist(p[1], p[2]) / (dist(p[0], p[1]) || 1), r2 = dist(p[2], p[3]) / (dist(p[1], p[2]) || 1);
    out.push(T([p[4][0] + 6, p[4][1] + 14], `B ${(r1 * 100).toFixed(1)}% · C ${(r2 * 100).toFixed(1)}%`, { size: 10 }));
    return out;
  } }),
  def({ id: 'headShoulders', name: 'Head & Shoulders', icon: 'waves', anchors: 5, build: (p) => {
    const out = zigzag(p, ['LS', 'T', 'H', 'T', 'RS']);
    const n0 = p[1], n1 = p[3];
    const ext = extendRay(n1, n0, 0.35), ext2 = extendRay(n0, n1, 0.35);
    out.push(L(ext2, ext, { dash: 'dash', width: 1 }));
    return out;
  } }),
  def({ id: 'trianglePattern', name: 'Triangle Pattern', icon: 'chart-no-axes-column', anchors: 4, build: (p) => {
    const out = [PG([p[0], p[1], p[3], p[2]], { close: true, dash: 'dot', width: 1, opacity: 0.6 })];
    const a = clipLineToRect(p[0], p[1], 4000, 4000, 4000), b = clipLineToRect(p[2], p[3], 4000, 4000, 4000);
    if (a) out.push(L(a[0], a[1]));
    if (b) out.push(L(b[0], b[1]));
    return out;
  } }),
  def({ id: 'threeDrives', name: 'Three Drives', icon: 'signal', anchors: 5, build: p => zigzag(p, ['1', '', '2', '', '3']) }),
  def({ id: 'elliottImpulse', name: 'Elliott Impulse', icon: 'activity', anchors: 6, build: p => zigzag(p, ['0', '1', '2', '3', '4', '5']) }),
  def({ id: 'elliottCorrection', name: 'Elliott Correction', icon: 'activity', anchors: 4, build: p => zigzag(p, ['0', 'A', 'B', 'C']) }),
  def({ id: 'elliottTriangle', name: 'Elliott Triangle', icon: 'activity', anchors: 6, build: p => zigzag(p, ['0', 'A', 'B', 'C', 'D', 'E']) }),
  def({ id: 'elliottDoubleCombo', name: 'Elliott Double Combo', icon: 'activity', anchors: 7, build: p => zigzag(p, ['0', 'W', 'X', 'Y', 'X', 'Z', '0']) }),
  def({ id: 'elliottTripleCombo', name: 'Elliott Triple Combo', icon: 'activity', anchors: 9, build: p => zigzag(p, ['0', 'W', 'X', 'Y', 'X', 'Z', 'X', 'Y', '0']) }),
  def({ id: 'cyclicLines', name: 'Cyclic Lines', icon: 'unfold-vertical', anchors: 2, levels: 'time', build: (p, ctx, item) => {
    const step = p[1][0] - p[0][0], out = [];
    for (const l of fibLevels(item, 'cyclicLines')) { const x = Math.round(p[0][0] + step * l.v) + 0.5; out.push(L([x, 0], [x, ctx.H], { color: l.color, width: 1 })); }
    return out;
  } }),
  def({ id: 'timeCycles', name: 'Time Cycles', icon: 'clock', anchors: 2, levels: 'time', build: (p, ctx, item) => {
    const step = p[1][0] - p[0][0], out = [];
    for (const l of fibLevels(item, 'timeCycles')) { const x = Math.round(p[0][0] + step * l.v) + 0.5; out.push(L([x, 0], [x, ctx.H], { color: l.color, width: 1, dash: 'dot' })); }
    return out;
  } }),
  def({ id: 'sineLine', name: 'Sine Line', icon: 'waves', anchors: 2, build: (p) => {
    const a = p[0], b = p[1], dx = b[0] - a[0];
    const amp = Math.abs(b[1] - a[1]) || 20;
    const cy = (a[1] + b[1]) / 2;
    const wave = [];
    for (let i = 0; i <= 160; i++) { const t = i / 160; wave.push([a[0] + dx * t, cy + Math.sin(t * TAU * 2) * amp]); }
    return [L(a, b, { dash: 'dot', width: 1, opacity: 0.4 }), PG(wave)];
  } }),
  def({ id: 'barPattern', name: 'Bar Pattern', icon: 'chart-candlestick', anchors: 2, build: (p, ctx, item) => {
    const r = rectFrom(p[0], p[1]);
    const source = item.pattern || (ctx.bars || []).filter(b => { const x = ctx.xAtTime(b.t); return x >= r.x && x <= r.x + r.w; });
    if (!source.length) return [T(p[0], 'No recorded candles in this range', { size: 11 }), L(p[0], p[1], { dash: 'dot' })];
    const top = Math.max(...source.map(b => b.h)), bottom = Math.min(...source.map(b => b.l));
    const yAt = v => top === bottom ? r.y + r.h / 2 : r.y + (top - v) / (top - bottom) * r.h;
    const w = r.w / source.length;
    const out = source.flatMap((b, i) => {
      const x = r.x + (i + 0.5) * w;
      return [L([x, yAt(b.h)], [x, yAt(b.l)], { color: b.c >= b.o ? ctx.upColor : ctx.downColor }),
        RD(x - w * 0.3, Math.min(yAt(b.o), yAt(b.c)), Math.max(1, w * 0.6), Math.max(1, Math.abs(yAt(b.c) - yAt(b.o))), { fill: true, fillAlpha: 0.8, color: b.c >= b.o ? ctx.upColor : ctx.downColor })];
    });
    return [...out, T([r.x, r.y - 7], `${source.length} recorded candles`, { size: 10 })];
  } }),
  def({ id: 'ghostFeed', name: 'Ghost Feed', icon: 'chart-candlestick', anchors: 'n', minAnchors: 2, build: (p, ctx) => {
    const out = [];
    for (let i = 1; i < p.length; i++) {
      const a = p[i - 1], b = p[i], x = b[0], w = Math.max(2, Math.abs(b[0] - a[0]) * 0.55);
      const col = b[1] <= a[1] ? ctx.upColor : ctx.downColor;
      out.push(L([x, a[1]], [x, b[1]], { color: col, opacity: 0.65 }));
      out.push(RD(x - w / 2, Math.min(a[1], b[1]), w, Math.max(1, Math.abs(a[1] - b[1])), { color: col, fill: true, fillAlpha: 0.35, dash: 'dash' }));
    }
    out.push(T(p[0], 'Manual projection', { size: 10, baseline: 'bottom' }));
    return out;
  } }),
];

// ------------------------------------------------------------------ group 6: arrows & marks
const arrows = [
  def({ id: 'arrow', name: 'Arrow', icon: 'arrow-right', anchors: 2, build: p => [AR(p[0], p[1])] }),
  def({ id: 'arrowMarker', name: 'Arrow Marker', icon: 'arrow-up-to-line', anchors: 2, build: p => [L(p[0], p[1], { width: 2.5 }), AR(p[0], p[1], { width: 2.5, head: 16 }), D(p[0], 4, { fill: true })] }),
  def({ id: 'arrowUp', name: 'Arrow Mark Up', icon: 'arrow-up-from-line', anchors: 1, build: p => [AR([p[0][0], p[0][1] + 18], [p[0][0], p[0][1] - 18], { width: 2, head: 14 })] }),
  def({ id: 'arrowDown', name: 'Arrow Mark Down', icon: 'arrow-right', anchors: 1, build: p => [AR([p[0][0], p[0][1] - 18], [p[0][0], p[0][1] + 18], { width: 2, head: 14 })] }),
  def({ id: 'arrowLeft', name: 'Arrow Mark Left', icon: 'chevron-left', anchors: 1, build: p => [AR([p[0][0] + 18, p[0][1]], [p[0][0] - 18, p[0][1]], { width: 2, head: 14 })] }),
  def({ id: 'arrowRight', name: 'Arrow Mark Right', icon: 'chevron-right', anchors: 1, build: p => [AR([p[0][0] - 18, p[0][1]], [p[0][0] + 18, p[0][1]], { width: 2, head: 14 })] }),
  def({ id: 'flag', name: 'Flag', icon: 'pin', anchors: 2, build: (p) => {
    const a = p[0], b = p[1];
    return [L(a, [a[0], b[1]]), CL([[a[0], b[1]], [b[0], b[1]], [b[0], b[1] + Math.abs(b[1] - a[1]) * 0.45], [a[0], b[1] + Math.abs(b[1] - a[1]) * 0.45]], { fill: true })];
  } }),
  def({ id: 'momentumArrow', name: 'Momentum Arrow', icon: 'zap', anchors: 2, build: p => [AR(p[0], p[1], { width: 3, head: 16 }), D(mid(p[0], p[1]), 5, { fill: true, opacity: 0.8 }), D(lerp(p[0], p[1], 0.3), 3, { fill: true, opacity: 0.5 })] }),
  def({ id: 'flowArrow', name: 'Flow Arrow', icon: 'waves', anchors: 2, build: (p) => {
    const n = norm(sub(p[1], p[0])), q = perp(n), out = [];
    const pts = [];
    for (let i = 0; i <= 40; i++) { const t = i / 40; pts.push(add(lerp(p[0], p[1], t), mul(q, Math.sin(t * TAU * 2) * 5))); }
    out.push(PG(smoothPath(pts, 4)), AR(pts[pts.length - 3], p[1], { head: 13 }));
    return out;
  } }),
  def({ id: 'emphasisArrow', name: 'Emphasis Arrow', icon: 'arrow-up-to-line', anchors: 2, build: p => [L(p[0], p[1], { width: 3 }), AR(p[0], p[1], { width: 3, head: 18 }), L(p[0], p[1], { width: 8, opacity: 0.12 })] }),
  def({ id: 'whisperArrow', name: 'Whisper Arrow', icon: 'arrow-right', anchors: 2, build: p => [AR(p[0], p[1], { width: 1, dash: 'dash', head: 9 })] }),
  def({ id: 'subtleArrow', name: 'Subtle Arrow', icon: 'arrow-right', anchors: 2, build: p => [AR(p[0], p[1], { width: 1, opacity: 0.55, head: 10 })] }),
  def({ id: 'divergenceArrow', name: 'Divergence', icon: 'move-diagonal-2', anchors: 2, build: (p) => {
    const n = norm(sub(p[1], p[0])), q = perp(n);
    return [AR(p[0], add(p[1], mul(q, -14)), { head: 12 }), AR(add(p[0], mul(q, 10)), add(p[1], mul(q, 12)), { head: 12, opacity: 0.7 })];
  } }),
  def({ id: 'journeyArrow', name: 'Journey', icon: 'move-horizontal', anchors: 2, build: (p) => {
    const out = [AR(p[0], p[1], { dash: 'dash', head: 12 })];
    for (const t of [0, 0.25, 0.5, 0.75, 1]) out.push(D(lerp(p[0], p[1], t), 3, { fill: true }));
    return out;
  } }),
  def({ id: 'forkArrow', name: 'Fork Arrow', icon: 'git-commit-horizontal', anchors: 2, build: (p) => {
    const n = norm(sub(p[1], p[0])), q = perp(n), L1 = dist(p[0], p[1]);
    const base = add(p[0], mul(n, L1 * 0.55));
    const end = add(base, mul(n, L1 * 0.45));
    return [AR(p[0], base, { head: 10 }), AR(base, add(end, mul(q, -L1 * 0.35)), { head: 11 }), AR(base, end, { head: 11 }), AR(base, add(end, mul(q, L1 * 0.35)), { head: 11 })];
  } }),
  def({ id: 'towerArrow', name: 'Tower', icon: 'square', anchors: 2, build: (p) => {
    const n = norm(sub(p[1], p[0])), q = perp(n), w = 9;
    const a = p[0], b = p[1], h = sub(b, mul(n, 16));
    return [CL([add(a, mul(q, w)), add(h, mul(q, w)), add(h, mul(q, w * 2)), add(b, mul(q, 0)), add(h, mul(q, -w * 2)), add(h, mul(q, -w)), add(a, mul(q, -w))], { fill: true, fillAlpha: 0.35 })];
  } }),
  def({ id: 'threePaths', name: 'Three Paths', icon: 'signal', anchors: 2, build: (p) => {
    const n = norm(sub(p[1], p[0])), q = perp(n), L1 = dist(p[0], p[1]);
    return [-1, 0, 1].map(k => AR(p[0], add(p[1], mul(q, k * L1 * 0.28)), k ? { head: 11, opacity: 0.8 } : { head: 11 }));
  } }),
];

// ------------------------------------------------------------------ group 7: text & notes
const textTools = [
  def({ id: 'text', name: 'Text', icon: 'type', anchors: 1, text: 'Text', build: (p, ctx, item) => [T(p[0], item.text || 'Text', { size: item.textSize || 12 })] }),
  def({ id: 'anchoredText', name: 'Anchored Text', icon: 'type', anchors: 2, text: 'Anchored text', build: (p, ctx, item) => [L(p[0], p[1], { dash: 'dot', width: 1, opacity: 0.7 }), D(p[0], 3, { fill: true }), T(p[1], item.text || 'Anchored text', { size: item.textSize || 12 })] }),
  def({ id: 'note', name: 'Note', icon: 'message-square-heart', anchors: 1, text: 'Note', build: (p, ctx, item) => noteBox(p[0], item.text || 'Note', item.textSize || 12) }),
  def({ id: 'anchoredNote', name: 'Anchored Note', icon: 'pin', anchors: 2, text: 'Note', build: (p, ctx, item) => [L(p[0], p[1], { dash: 'dot', width: 1 }), D(p[0], 3.5, { fill: true }), ...noteBox(p[1], item.text || 'Note', item.textSize || 12)] }),
  def({ id: 'callout', name: 'Callout', icon: 'message-square-heart', anchors: 2, text: 'Callout', build: (p, ctx, item) => {
    const txt = item.text || 'Callout', size = item.textSize || 12, w = Math.min(280, textW(txt, size) + 22);
    const h = (String(txt).split('\n').length) * (size + 5) + 14;
    const box = [p[1][0] - w / 2, p[1][1] - h / 2];
    return [L(p[0], [p[1][0], box[1] + h], { width: 1 }), RD(box[0], box[1], w, h, { fill: true, round: 10, fillAlpha: 0.95 }), T([box[0] + 11, box[1] + 7], txt, { size, baseline: 'top' })];
  } }),
  def({ id: 'priceLabel', name: 'Price Label', icon: 'star', anchors: 1, build: (p, ctx) => [B(p[0], priceLabel(ctx, p[0][1]))] }),
  def({ id: 'priceNote', name: 'Price Note', icon: 'book-text', anchors: 1, text: 'Price note', build: (p, ctx, item) => noteBox([p[0][0], p[0][1] - 30], `${priceLabel(ctx, p[0][1])}\n${item.text || 'Price note'}`, item.textSize || 11) }),
  def({ id: 'signpost', name: 'Signpost', icon: 'pin', anchors: 2, text: 'Signpost', build: (p, ctx, item) => {
    const txt = item.text || 'Signpost', size = item.textSize || 12, w = textW(txt, size) + 24;
    return [L(p[0], [p[0][0], p[1][1]], { width: 1 }), CL([[p[0][0], p[1][1]], [p[0][0] + w, p[1][1]], [p[0][0] + w + 8, p[1][1] + 10], [p[0][0] + w, p[1][1] + 20], [p[0][0], p[1][1] + 20]], { fill: true }), T([p[0][0] + 9, p[1][1] + 5], txt, { size, baseline: 'top' })];
  } }),
  def({ id: 'comment', name: 'Comment', icon: 'message-square-heart', anchors: 1, text: 'Comment', build: (p, ctx, item) => {
    const txt = item.text || 'Comment', size = item.textSize || 12, w = textW(txt, size) + 26, h = size + 18;
    return [RD(p[0][0], p[0][1] - h, w, h, { fill: true, round: 10, fillAlpha: 0.95 }), CL([[p[0][0] + 12, p[0][1]], [p[0][0] + 24, p[0][1] + 7], [p[0][0] + 26, p[0][1]]], { fill: true }), T([p[0][0] + 13, p[0][1] - h + 8], txt, { size, baseline: 'top' })];
  } }),
  def({ id: 'image', name: 'Image', icon: 'camera', anchors: 2, build: (p, ctx, item) => [IMG(p[0], p[1], { src: item.src || '', fit: true })] }),
  def({ id: 'emoji', name: 'Emoji', icon: 'smile', anchors: 1, build: (p, ctx, item) => [T([p[0][0], p[0][1] + 16], item.text || '🙂', { size: item.textSize || 28, align: 'center' })] }),
  def({ id: 'iconMark', name: 'Icon', icon: 'star', anchors: 1, build: (p, ctx, item) => [{ k: 'image', x: p[0][0] - 12, y: p[0][1] - 12, w: 24, h: 24, icon: item.icon || 'star', src: '' }] }),
];

// ------------------------------------------------------------------ group 8: projection & measure
function positionShapes(p, long, ctx, item) {
  const [entry, target, stop] = p;
  // While placing the target the stop anchor does not exist yet.
  if (!target) return [];
  if (!stop) return [R(entry, target, { fill: true, fillColor: ctx.upColor || '#23a26d', fillAlpha: 0.18 }),
    L(entry, [target[0], entry[1]]), B(target, `Target ${priceLabel(ctx, target[1])}`, { small: true })];
  const x0 = Math.min(entry[0], target[0], stop[0]), x1 = Math.max(entry[0], target[0], stop[0]);
  const up = long ? 1 : -1;
  const profit = up > 0 ? [target[1], entry[1]] : [entry[1], target[1]];
  const risk = up > 0 ? [entry[1], stop[1]] : [stop[1], entry[1]];
  const between = (a, b) => [Math.min(a, b), Math.max(a, b) - Math.min(a, b)];
  const [py, ph] = between(profit[0], profit[1]);
  const [ry, rh] = between(risk[0], risk[1]);
  const tick = ctx.tick || 0.25, pv = ctx.pointValue || 0;
  const dec = ctx.decimals ?? 2;
  const qty = Math.max(1, +item.qty || 1);
  const price = anchor => ctx.priceAt ? ctx.priceAt(anchor[1]) : 0;
  const entryPrice = price(entry);
  const targetTicks = Math.round((price(target) - entryPrice) * up / tick) || 0;
  const stopTicks = Math.round((price(stop) - entryPrice) * up / tick) || 0;
  const rr = stopTicks < 0 && targetTicks > 0 ? (targetTicks / -stopTicks).toFixed(2) : '—';
  const levelLabel = (name, anchor, ticks) => {
    const amount = Math.abs(ticks) * tick * pv * qty;
    const currency = isNseSymbol(ctx.symbol) ? '₹' : '$';
    const cash = pv > 0 ? ` · ${currency}${Number(amount.toFixed(2))}` : '';
    return `${name}  ${ticks > 0 ? '+' : ''}${ticks}t${cash} · ${price(anchor).toFixed(dec)}`;
  };
  return [
    RD(x0, py, x1 - x0, ph, { fill: true, fillColor: ctx.upColor || '#23a26d', fillAlpha: 0.18, color: ctx.upColor || '#23a26d' }),
    RD(x0, ry, x1 - x0, rh, { fill: true, fillColor: ctx.downColor || '#d9534f', fillAlpha: 0.16, color: ctx.downColor || '#d9534f' }),
    L([x0, entry[1]], [x1, entry[1]]),
    T([x0 + 6, long ? py + 5 : py + ph - 5], levelLabel('Target', target, targetTicks), { size: 10, baseline: long ? 'top' : 'bottom' }),
    T([x0 + 6, long ? ry + rh - 5 : ry + 5], levelLabel('Stop', stop, stopTicks), { size: 10, baseline: long ? 'bottom' : 'top' }),
    T([x1 - 4, entry[1] - 6], `R:R ${rr} · ${qty} × ${ctx.symbol || ''}`, { size: 10, align: 'right' }),
    B([x1 - 4, entry[1] + 12], `Entry ${entryPrice.toFixed(dec)}`, { align: 'right', small: true }),
  ];
}
const projections = [
  def({ id: 'longPosition', name: 'Long Position', icon: 'arrow-up-from-line', anchors: 3, qty: 1, build: (p, ctx, item) => positionShapes(p, true, ctx, item) }),
  def({ id: 'shortPosition', name: 'Short Position', icon: 'arrow-up-to-line', anchors: 3, qty: 1, build: (p, ctx, item) => positionShapes(p, false, ctx, item) }),
  def({ id: 'positionForecast', name: 'Position Forecast', icon: 'chart-area', anchors: 3, qty: 1, build: (p, ctx, item) => {
    const out = positionShapes(p, true, ctx, item);
    out.push(L(p[0], p[1], { dash: 'dash', width: 1, opacity: 0.7 }));
    out.push(T([p[1][0] + 6, p[1][1] - 8], 'Forecast', { size: 10 }));
    return out;
  } }),
  def({ id: 'priceRange', name: 'Price Range', icon: 'move-horizontal', anchors: 2, build: (p, ctx) => {
    const x0 = Math.min(p[0][0], p[1][0]), x1 = Math.max(p[0][0], p[1][0]);
    const y0 = Math.min(p[0][1], p[1][1]), y1 = Math.max(p[0][1], p[1][1]);
    const dp = ctx.priceAt ? ctx.priceAt(p[1][1]) - ctx.priceAt(p[0][1]) : 0;
    const ticks = ctx.tick ? Math.round(dp / ctx.tick) : 0;
    return [RD(x0, y0, x1 - x0, y1 - y0, { fill: true, fillAlpha: 0.12, dash: 'dot' }), L([x0, y0], [x1, y0]), L([x0, y1], [x1, y1]), B([(x0 + x1) / 2, y0 - 12], `${dp >= 0 ? '+' : ''}${dp.toFixed(ctx.decimals)} · ${ticks} ticks`, { align: 'center' })];
  } }),
  def({ id: 'dateRange', name: 'Date Range', icon: 'move-horizontal', anchors: 2, build: (p, ctx) => {
    const x0 = Math.min(p[0][0], p[1][0]), x1 = Math.max(p[0][0], p[1][0]);
    const bars = Math.round((x1 - x0) / (ctx.barW || 1));
    return [RD(x0, 0, x1 - x0, ctx.H, { fill: true, fillAlpha: 0.07, dash: 'dot' }), L([x0, 0], [x0, ctx.H]), L([x1, 0], [x1, ctx.H]), B([(x0 + x1) / 2, 14], `${bars} bars`, { align: 'center' })];
  } }),
  def({ id: 'datePriceRange', name: 'Date & Price Range', icon: 'grid-2x2', anchors: 2, build: (p, ctx) => {
    const r = rectFrom(p[0], p[1]);
    const dp = ctx.priceAt ? ctx.priceAt(p[1][1]) - ctx.priceAt(p[0][1]) : 0;
    const bars = Math.round(r.w / (ctx.barW || 1));
    return [RD(r.x, r.y, r.w, r.h, { fill: true, fillAlpha: 0.08, dash: 'dot' }), B([r.x + r.w / 2, r.y - 12], `${bars} bars · ${dp >= 0 ? '+' : ''}${dp.toFixed(ctx.decimals)}`, { align: 'center' })];
  } }),
  def({ id: 'ruler', name: 'Ruler', icon: 'ruler', anchors: 2, build: (p, ctx, item) => {
    const dp = ctx.priceAt ? ctx.priceAt(p[1][1]) - ctx.priceAt(p[0][1]) : 0;
    const ticks = ctx.tick ? Math.round(dp / ctx.tick) : 0;
    const pct = ctx.priceAt && ctx.priceAt(p[0][1]) ? dp / ctx.priceAt(p[0][1]) * 100 : 0;
    const bars = Math.round((p[1][0] - p[0][0]) / (ctx.barW || 1));
    const dollar = ctx.pointValue ? Math.abs(dp) * ctx.pointValue * (+item.qty || 1) : null;
    return [AR(p[0], p[1], { head: 11 }), R(p[0], p[1], { fill: true, fillAlpha: 0.06 }), B(mid(p[0], p[1]), `${dp >= 0 ? '+' : ''}${dp.toFixed(ctx.decimals)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%) · ${ticks}t${dollar != null ? ' · $' + dollar.toFixed(0) : ''} · ${bars} bars`, {})];
  } }),
];

// ------------------------------------------------------------------ group 9: volume based
const volumeTools = [
  def({ id: 'fixedRangeProfile', name: 'Fixed Range Volume Profile', icon: 'chart-bar-big', anchors: 2, build: (p, ctx, item) => {
    const x0 = Math.min(p[0][0], p[1][0]), x1 = Math.max(p[0][0], p[1][0]);
    const prof = ctx.profile;
    if (!prof || !prof.rows || !prof.rows.length) {
      return [RD(x0, ctx.H * 0.3, x1 - x0, ctx.H * 0.4, { dash: 'dash', opacity: 0.5 }), T([x0 + 8, ctx.H * 0.5], item.profileError || 'Loading the volume profile…', { size: 11 })];
    }
    const rows = prof.rows, max = Math.max(...rows.map(r => (r[1] + r[2]) || 0), 1);
    const width = Math.min(x1 - x0, Math.max(80, (x1 - x0) * 0.45));
    const out = [], yOf = pt => ctx.yAtPrice ? ctx.yAtPrice(pt * prof.tick) : 0;
    for (const [pt, sell, buy] of rows) {
      const y = yOf(pt), tot = sell + buy, w = tot / max * width;
      const h = Math.max(1, Math.abs(yOf(pt + 1) - yOf(pt)) - 1);
      if (!w) continue;
      out.push(RD(x1 - w * (buy / (tot || 1)), y - h / 2, w * (buy / (tot || 1)), h, { fill: true, fillColor: ctx.upColor || '#d97757', fillAlpha: 0.55, color: 'transparent', width: 0 }));
      out.push(RD(x1 - w, y - h / 2, w * (sell / (tot || 1)), h, { fill: true, fillColor: ctx.downColor || '#cecece', fillAlpha: 0.45, color: 'transparent', width: 0 }));
    }
    for (const [pt, label, col] of [[prof.poc, 'POC', '#f2b01e'], [prof.vah, 'VAH', '#8a8f99'], [prof.val, 'VAL', '#8a8f99']]) {
      if (pt == null) continue;
      const y = yOf(pt);
      out.push(L([x1 - width, y], [x1, y], { color: col, width: 1, dash: label === 'POC' ? 'solid' : 'dash' }));
      out.push(T([x1 + 3, y - 2], `${label} ${(pt * prof.tick).toFixed(ctx.decimals)}`, { size: 10, color: col, baseline: 'bottom' }));
    }
    out.push(T([x1 - width, ctx.H * 0.08], `${(prof.total || 0).toLocaleString('en-US')} contracts`, { size: 10 }));
    return out;
  } }),
  def({ id: 'anchoredVwap', name: 'Anchored VWAP', icon: 'activity', anchors: 2, build: (p, ctx, item) => {
    const v = ctx.vwap;
    if (!v || !v.points || !v.points.length) return [T(p[0], 'VWAP needs bars in this range', { size: 11 }), D(p[0], 3, { fill: true })];
    const out = [PG(v.points)]; out.push(B(p[0], item.text || 'Anchored VWAP', { small: true }));
    const bands = Math.max(0, Math.min(3, +item.bands || 0));
    for (let k = 1; k <= bands; k++) for (const s of [1, -1]) out.push(PG(v.points.map(([x, y], i) => [x, y + s * k * v.sd[i] * (v.sd[i] ? 1 : 0)]), { width: 1, dash: 'dash', opacity: 0.65 }));
    return out;
  } }),
];

const brushes = [
  def({ id: 'pencil', name: 'Pencil', icon: 'pencil', anchors: 'free', width: 1.5, build: p => [PG(smoothPath(p, 6))] }),
  def({ id: 'highlighter', name: 'Highlighter', icon: 'paintbrush', anchors: 'free', width: 9, build: p => [PG(p, { width: 9, opacity: 0.32 })] }),
];

// ------------------------------------------------------------------ catalogue
export const TOOL_GROUPS = [
  { id: 'lines', name: 'Lines', icon: 'trending-up', tools: lines },
  { id: 'pitchforks', name: 'Pitchforks', icon: 'spline', tools: pitchforks },
  { id: 'shapes', name: 'Shapes', icon: 'square', tools: shapes },
  { id: 'fib', name: 'Fib and Gann', icon: 'layers', tools: fibTools },
  { id: 'patterns', name: 'Patterns', icon: 'waves', tools: patterns },
  { id: 'arrows', name: 'Arrows and marks', icon: 'arrow-right', tools: arrows },
  { id: 'text', name: 'Text and notes', icon: 'type', tools: textTools },
  { id: 'projection', name: 'Projection and measure', icon: 'ruler', tools: projections },
  { id: 'volume', name: 'Volume based', icon: 'chart-bar-big', tools: volumeTools },
  { id: 'brushes', name: 'Brushes', icon: 'pencil', tools: brushes },
];

// the measure tool is kept outside the groups (it is ephemeral and lives in the toolbar toggles)
export const MEASURE = def({ id: 'measure', name: 'Measure', icon: 'ruler', anchors: 2, group: 'tools',
  build: (p, ctx) => {
    const [a, b] = p;
    const dp = ctx.priceAt ? ctx.priceAt(b[1]) - ctx.priceAt(a[1]) : 0;
    const ticks = ctx.tick ? Math.round(dp / ctx.tick) : 0;
    const base = ctx.priceAt ? ctx.priceAt(a[1]) : 0;
    const pct = base ? dp / base * 100 : 0;
    const bars = Math.round((b[0] - a[0]) / (ctx.barW || 1));
    const sgn = v => (v >= 0 ? '+' : '');
    return [
      R(a, b, { fill: true, fillAlpha: 0.12, dash: 'dot' }),
      L(a, b),
      B([(a[0] + b[0]) / 2, Math.min(a[1], b[1]) - 12],
        `${sgn(dp)}${dp.toFixed(ctx.decimals)} (${sgn(pct)}${pct.toFixed(2)}%) · ${ticks}t · ${bars} bars`,
        { align: 'center' }),
    ];
  } });

export const TOOLS = Object.create(null);
for (const g of TOOL_GROUPS) for (const t of g.tools) { t.group = g.id; TOOLS[t.id] = t; }
TOOLS.measure = MEASURE;

export const TOOL_LIST = [...TOOL_GROUPS.flatMap(g => g.tools), MEASURE];
export let TOOL_COUNT = TOOL_GROUPS.reduce((n, g) => n + g.tools.length, 0);

export function toolDef(id) { return TOOLS[id] || null; }
export function groupOf(id) { return TOOLS[id]?.group || null; }
export function toolLevels(toolId, item) { return normalizeLevels(item && item.levels, toolId); }
export function defaultItem(toolId, pts, extra = {}) {
  const d = toolDef(toolId) || MEASURE;
  return {
    id: extra.id || newId(), type: toolId, pts: pts || [],
    color: d.color, width: d.width || STYLE_DEFAULT.width, style: d.style || STYLE_DEFAULT.style,
    fill: d.fill ?? null, fillAlpha: d.fillAlpha ?? STYLE_DEFAULT.fillAlpha,
    text: d.text || '', textSize: d.textSize || STYLE_DEFAULT.textSize, textColor: d.textColor || null,
    qty: d.qty, bands: d.id === 'anchoredVwap' ? 0 : undefined,
    levels: d.levels ? defaultLevels(d.baseId || toolId) : undefined,
    locked: false, hidden: false, name: extra.name || d.name, tfs: null,
    ...(d.baseId ? { baseId: d.baseId } : {}),
    ...(d.extendLeft !== undefined ? { extendLeft: d.extendLeft } : {}),
    ...(d.extendRight !== undefined ? { extendRight: d.extendRight } : {}),
    ...extra,
  };
}
// the tools that build a level list and so get the fib settings editor
export const LEVEL_TOOLS = new Set(TOOL_LIST.filter(t => t.levels).map(t => t.id));
export { defaultLevels };

const builtinIds = new Set(Object.keys(TOOLS));
const customIds = new Set();
const safeColour = value => typeof value === 'string' && /^(#[0-9a-f]{3,8}|rgba?\([\d.,%\s]+\)|hsla?\([\d.,%\s]+\)|transparent)$/i.test(value);

// Declarative extensions reuse an existing, tested drawing geometry. No generated source is
// evaluated. Saved drawings retain the base and styles so they render before providers reconnect.
export function registerDrawingExtension(manifest) {
  if (!manifest || manifest.kind !== 'drawing' || !/^[a-z][a-z0-9_-]{0,63}$/.test(manifest.id || '')) throw new Error('Invalid drawing extension id');
  if (builtinIds.has(manifest.id)) throw new Error('An extension cannot replace a built-in drawing');
  const base = builtinIds.has(manifest.base) ? toolDef(manifest.base) : null;
  if (!base || manifest.base === 'measure') throw new Error('Unsupported base drawing');
  const name = String(manifest.name || manifest.title || '').trim();
  if (!name || name.length > 80) throw new Error('A drawing extension needs a name of up to 80 characters');
  const style = manifest.style || {};
  const defaults = {};
  for (const k of ['color', 'fill', 'textColor']) {
    if (style[k] != null) {
      if (!safeColour(style[k])) throw new Error('Invalid drawing colour');
      defaults[k] = style[k];
    }
  }
  for (const [k, min, max] of [['width', 0.5, 12], ['fillAlpha', 0, 1], ['textSize', 8, 72]]) {
    if (style[k] !== undefined) {
      if (typeof style[k] !== 'number' || !Number.isFinite(style[k]) || style[k] < min || style[k] > max) throw new Error(`Invalid drawing ${k}`);
      defaults[k] = style[k];
    }
  }
  if (style.style != null) {
    if (!['solid', 'dash', 'dot', 'longdash'].includes(style.style)) throw new Error('Invalid drawing line style');
    defaults.style = style.style;
  }
  const custom = { ...base, ...defaults, id: manifest.id, name, baseId: base.id, group: 'custom', custom: true,
    extendLeft: manifest.extendLeft === true, extendRight: manifest.extendRight === true };
  let group = TOOL_GROUPS.find(g => g.id === 'custom');
  if (!group) { group = { id: 'custom', name: 'My tools', icon: 'square', tools: [] }; TOOL_GROUPS.push(group); }
  const prior = TOOLS[custom.id];
  if (prior) {
    const i = group.tools.findIndex(d => d.id === custom.id);
    if (i >= 0) group.tools[i] = custom;
    const j = TOOL_LIST.findIndex(d => d.id === custom.id);
    if (j >= 0) TOOL_LIST[j] = custom;
  } else { group.tools.push(custom); TOOL_LIST.push(custom); TOOL_COUNT++; }
  TOOLS[custom.id] = custom;
  customIds.add(custom.id);
  if (custom.levels) LEVEL_TOOLS.add(custom.id);
  return custom;
}

export function unregisterDrawingExtension(id) {
  if (!customIds.has(id)) return false;
  delete TOOLS[id]; customIds.delete(id); LEVEL_TOOLS.delete(id);
  const group = TOOL_GROUPS.find(g => g.id === 'custom');
  if (group) {
    group.tools = group.tools.filter(t => t.id !== id);
    if (!group.tools.length) TOOL_GROUPS.splice(TOOL_GROUPS.indexOf(group), 1);
  }
  const i = TOOL_LIST.findIndex(t => t.id === id);
  if (i >= 0) TOOL_LIST.splice(i, 1);
  TOOL_COUNT--;
  return true;
}
