// Price scale: percent, indexed to 100, inverted, and price zoom tied to time.
// The pane keeps its range in prices. Percent and index only change the numbers on the axis, so drawings and
// indicators stay where they are.

export const SCALE_MODES = [['price', 'Price'], ['percent', 'Percent'], ['index', 'Indexed to 100']];

/** The scale a chart uses: comparing symbols needs a common unit, so prices become percent. */
export const scaleMode = s => s.scaleMode && s.scaleMode !== 'price' ? s.scaleMode : s.compare?.length ? 'percent' : 'price';

export const toScale = (mode, base, v) => mode === 'percent' ? (v - base) / base * 100 : mode === 'index' ? v / base * 100 : v;
export const fromScale = (mode, base, u) => mode === 'percent' ? base * (1 + u / 100) : mode === 'index' ? base * u / 100 : u;

export function fmtScale(mode, u) {
  const v = Math.abs(u) < 0.005 ? 0 : u;
  if (mode === 'index') return v.toFixed(2);
  return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2) + '%';
}

/** Pixel of an already projected value in a pane, the right way up or upside down (p.flip). */
export const paneY = (p, f) => { const k = (p.hi - f) / (p.hi - p.lo || 1); return p.top + (p.flip ? 1 - k : k) * p.h; };
export const paneValue = (p, y) => { const k = (y - p.top) / p.h; return p.hi - (p.flip ? 1 - k : k) * (p.hi - p.lo); };

/** The same range `factor` times as tall around `at` (default: its middle). */
export function scaleRange(lo, hi, factor, at = (lo + hi) / 2) { return [at - (at - lo) * factor, at + (hi - at) * factor]; }

/** Bar spacing for a price zoom of `factor` when the two are tied: a taller range shows more bars. */
export function tiedSpacing(spacing, factor, min, max) {
  const next = Math.max(min, Math.min(max, spacing / factor));
  return { spacing: next, factor: spacing / next };
}

/** Spacing and right offset that put [from, to] (fractional slot edges) across the plot of an n-bar chart. */
export function fitSlots(from, to, n, plotW, min, max) {
  const spacing = Math.max(min, Math.min(max, plotW / Math.max(1e-6, to - from)));
  return { spacing, ro: to - n + 0.5 };
}

/**
 * Draw a layer that only knows an upright pane into an upside-down one: the canvas is mirrored around the pane's
 * middle and each text is mirrored back, so it stays readable.
 */
export function drawUpright(ctx, p, draw) {
  if (!p.flip) return draw();
  const swap = { top: 'bottom', hanging: 'bottom', bottom: 'top', ideographic: 'top', alphabetic: 'top', middle: 'middle' };
  const own = {};
  for (const k of ['fillText', 'strokeText']) {
    const real = ctx[k];
    own[k] = Object.getOwnPropertyDescriptor(ctx, k);
    ctx[k] = (text, x, y, ...rest) => {
      ctx.save(); ctx.translate(0, 2 * y); ctx.scale(1, -1); ctx.textBaseline = swap[ctx.textBaseline] || 'middle';
      real.call(ctx, text, x, y, ...rest);
      ctx.restore();
    };
  }
  ctx.save(); ctx.translate(0, 2 * p.top + p.h); ctx.scale(1, -1);
  p.flip = false;
  try { return draw(); } finally {
    p.flip = true; ctx.restore();
    for (const k in own) if (own[k]) Object.defineProperty(ctx, k, own[k]); else delete ctx[k];
  }
}
