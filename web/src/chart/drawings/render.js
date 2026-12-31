// Canvas painting for the generic shape list produced by types.js. Pure at import time (no DOM),
// so it can be imported by node tests when only the geometry is exercised.
import { T, font } from '../theme.js';
import { inkOn } from '../theme-roles.js';
import { arrowPoly } from './hit.js';

export const DASHES = { solid: [], dash: [7, 4], dot: [2, 3], longdash: [12, 5] };

export function roundRect(ctx, x, y, w, h, r) {
  r = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function resolveColor(c, fallback) {
  if (!c) return fallback;
  return c;
}
function fillOf(shape, item) {
  const raw = shape.fillColor ?? shape.fill ?? item.fill;
  if (raw === true || raw === 'auto') {
    const c = shape.fill === 'auto' ? T.tooltip : resolveColor(shape.fillColor || item.fill || item.color, T.drawing);
    return { color: c, alpha: shape.fillAlpha ?? (shape.fill === 'auto' ? 0.95 : item.fillAlpha ?? 0.12) };
  }
  if (typeof raw === 'string') return { color: raw, alpha: shape.fillAlpha ?? item.fillAlpha ?? 0.12 };
  return null;
}

// env: { imageFor(src) -> Image|null, iconFor(name, color, size) -> Image|null }
export function drawShapes(ctx, shapes, item = {}, env = {}) {
  for (const shape of shapes) drawShape(ctx, shape, item, env);
}

export function drawShape(ctx, shape, item, env = {}) {
  const color = resolveColor(shape.color, item.color || T.drawing);
  const width = shape.width ?? item.width ?? 1.5;
  const dash = DASHES[shape.dash || item.style] || [];
  const alpha = shape.opacity ?? 1;
  const oldAlpha = ctx.globalAlpha;

  ctx.save();
  ctx.globalAlpha = oldAlpha * alpha;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = Math.max(0.5, width);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.setLineDash(dash);
  const fill = fillOf(shape, item);

  switch (shape.k) {
    case 'poly': {
      const pts = shape.pts || [];
      if (!pts.length) break;
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      if (shape.close) ctx.closePath();
      if (fill && shape.close) { ctx.globalAlpha = oldAlpha * alpha * fill.alpha; ctx.fillStyle = fill.color; ctx.fill(); ctx.globalAlpha = oldAlpha * alpha; ctx.fillStyle = color; }
      if (width > 0) ctx.stroke();
      break;
    }
    case 'rect': {
      const r = shape.round || 0;
      if (r) roundRect(ctx, shape.x, shape.y, shape.w, shape.h, r); else { ctx.beginPath(); ctx.rect(shape.x, shape.y, shape.w, shape.h); }
      if (fill) { ctx.globalAlpha = oldAlpha * alpha * fill.alpha; ctx.fillStyle = fill.color; ctx.fill(); ctx.globalAlpha = oldAlpha * alpha; }
      if (width > 0) { ctx.strokeStyle = color; ctx.stroke(); }
      break;
    }
    case 'ellipse': {
      ctx.beginPath(); ctx.ellipse(shape.c[0], shape.c[1], Math.abs(shape.rx), Math.abs(shape.ry), shape.rot || 0, 0, Math.PI * 2);
      if (fill) { ctx.globalAlpha = oldAlpha * alpha * fill.alpha; ctx.fillStyle = fill.color; ctx.fill(); ctx.globalAlpha = oldAlpha * alpha; }
      if (width > 0) ctx.stroke();
      break;
    }
    case 'arc': {
      ctx.beginPath(); ctx.arc(shape.c[0], shape.c[1], Math.abs(shape.r), shape.a0, shape.a1, shape.a1 < shape.a0);
      ctx.stroke();
      break;
    }
    case 'dot': {
      ctx.beginPath(); ctx.arc(shape.c[0], shape.c[1], Math.max(1, shape.r), 0, Math.PI * 2);
      ctx.fillStyle = shape.fill === false ? 'transparent' : (shape.fillColor || color);
      if (shape.fill !== false) ctx.fill();
      if (shape.stroke !== false && width > 0) { ctx.strokeStyle = color; ctx.stroke(); }
      break;
    }
    case 'arrow': {
      const poly = arrowPoly(shape);
      ctx.beginPath(); ctx.moveTo(shape.a[0], shape.a[1]); ctx.lineTo(shape.b[0], shape.b[1]); ctx.stroke();
      ctx.beginPath(); poly.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath();
      ctx.fillStyle = color; ctx.fill();
      break;
    }
    case 'text': {
      const size = shape.size || item.textSize || 12;
      const weight = shape.weight || (shape.bold ? 700 : 500);
      ctx.font = shape.italic ? `italic ${weight} ${size}px ${T.font.replace(/^\d+ /, '')}` : font(size, weight);
      ctx.fillStyle = shape.color || item.textColor || item.color || T.text;
      ctx.textAlign = shape.align || item.align || 'left';
      ctx.textBaseline = shape.baseline || 'alphabetic';
      const lines = String(shape.text ?? '').split('\n');
      lines.forEach((line, i) => ctx.fillText(line, shape.at[0], shape.at[1] + i * (size + 5)));
      break;
    }
    case 'badge': {
      const size = shape.small ? 10 : (shape.size || 11);
      ctx.font = font(size, 600);
      const text = String(shape.text ?? '');
      const w = ctx.measureText(text).width + 12, h = size + 9;
      const x = shape.align === 'center' ? shape.at[0] - w / 2 : shape.align === 'right' ? shape.at[0] - w : shape.at[0];
      const y = shape.at[1] - (shape.baseline === 'bottom' ? h : 0);
      ctx.fillStyle = shape.color || item.color || T.accent;
      roundRect(ctx, x, y, w, h, 3); ctx.fill();
      ctx.fillStyle = inkOn(shape.color || item.color || T.accent);
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(text, x + 6, y + h / 2 + 0.5);
      break;
    }
    case 'image': {
      const img = shape.src ? env.imageFor && env.imageFor(shape.src) : (shape.icon && env.iconFor && env.iconFor(shape.icon, shape.color || item.color || T.text, 24));
      if (img && img.complete && img.naturalWidth) {
        ctx.save(); ctx.globalAlpha = oldAlpha * alpha;
        const pad = shape.icon ? 4 : 0;
        ctx.drawImage(img, shape.x + pad, shape.y + pad, shape.w - pad * 2, shape.h - pad * 2);
        ctx.restore();
      } else {
        ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
        ctx.strokeRect(shape.x, shape.y, shape.w, shape.h);
        ctx.fillStyle = T.text2; ctx.font = font(10, 500); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(shape.icon ? 'Icon' : 'Image', shape.x + shape.w / 2, shape.y + shape.h / 2);
      }
      break;
    }
    default: break;
  }
  ctx.restore();
  ctx.globalAlpha = oldAlpha;
}
