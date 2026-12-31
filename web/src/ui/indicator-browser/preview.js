// Theme-aware Canvas 2D preview renderer for the indicator browser.
// Renders real indicator output when chart bars are supplied and compute() yields drawable data,
// or a crisp schematic preview styled with live theme colours (T) labelled "Illustrative preview".
import { T, font } from '../../chart/theme.js';
import { resolveColor, LINE_FALLBACK } from '../../chart/theme-roles.js';
import { indicatorArtworkFamily } from '../indicator-art.js';

const finite = v => typeof v === 'number' && Number.isFinite(v);

/** Compute a quick preview result on the trailing slice of real chart bars (never invents market data). */
export function computePreviewResult(entry, chartContext) {
  if (!entry || entry.isStudy || typeof entry.compute !== 'function') return null;
  const bars = chartContext?.bars;
  if (!Array.isArray(bars) || bars.length < 5) return null;
  const needs = Array.isArray(entry.needs) ? entry.needs : [];
  if (needs.some(n => ['options', 'external', 'sessionBars', 'htfBars', 'book'].includes(n))) return null;

  try {
    const res = entry.compute({
      bars,
      tick: chartContext.tick ?? 0.25,
      symbol: chartContext.symbol || '',
      trades: chartContext.trades || [],
      chartTf: chartContext.chartTf || 300,
    });
    if (!res) return null;
    const hasPlot = (res.plots || []).some(p => p.visible !== false && p.values && p.values.some(finite));
    const hasShape = (res.shapes || []).length > 0;
    const hasRows = (res.rows || []).some(r => r.values && r.values.some(finite));
    if (!hasPlot && !hasShape && !hasRows) return null;
    return res;
  } catch {
    return null;
  }
}

function drawGrid(ctx, W, H, top, bottom) {
  ctx.strokeStyle = T.grid;
  ctx.lineWidth = 1;
  for (let i = 1; i <= 3; i++) {
    const y = Math.round(top + (bottom - top) * (i / 4)) + 0.5;
    ctx.beginPath(); ctx.moveTo(8, y); ctx.lineTo(W - 8, y); ctx.stroke();
  }
}

function drawCandles(ctx, bars, xAt, yAt, bw) {
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const x = xAt(i);
    const up = b.c >= b.o;
    ctx.fillStyle = up ? T.up : T.down;
    ctx.fillRect(Math.round(x) - 0.5, yAt(b.h), 1, Math.max(1, yAt(b.l) - yAt(b.h)));
    const y0 = yAt(Math.max(b.o, b.c)), y1 = yAt(Math.min(b.o, b.c));
    ctx.fillRect(Math.round(x - bw / 2), y0, bw, Math.max(1, y1 - y0));
  }
}

function drawLivePreview(ctx, W, H, entry, bars, res) {
  const sliceCount = Math.min(bars.length, 48);
  const start = bars.length - sliceCount;
  const visBars = bars.slice(start);
  const padL = 10, padR = 10, padT = 12, padB = 18;
  const plotW = W - padL - padR;
  const step = plotW / Math.max(1, sliceCount);
  const bw = Math.max(2, Math.floor(step * 0.55));
  const xAt = i => padL + (i + 0.5) * step;

  const isPane = entry.position === 'pane';

  if (entry.display === 'table' && res.rows?.length) {
    // Compact Bar Statistics preview table
    const rows = res.rows.slice(0, 4);
    const rowH = Math.floor((H - padT - padB) / rows.length);
    rows.forEach((row, r) => {
      const y = padT + r * rowH;
      let maxAbs = 0;
      for (let i = start; i < bars.length; i++) {
        const v = row.values[i];
        if (finite(v)) maxAbs = Math.max(maxAbs, Math.abs(v));
      }
      for (let i = 0; i < sliceCount; i++) {
        const v = row.values[start + i];
        if (!finite(v)) continue;
        const k = maxAbs > 0 ? Math.min(1, Math.abs(v) / maxAbs) : 0.3;
        ctx.fillStyle = v >= 0 ? T.up : T.down;
        ctx.globalAlpha = 0.16 + 0.65 * k;
        ctx.fillRect(padL + i * step + 0.5, y + 1, Math.max(1, step - 1), rowH - 2);
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = T.text;
      ctx.font = font(9.5, 600);
      ctx.textBaseline = 'middle';
      ctx.fillText(row.title, padL + 4, y + rowH / 2);
    });
    return;
  }

  const priceTop = padT;
  const priceBot = isPane ? Math.floor(H * 0.44) : H - padB;
  drawGrid(ctx, W, H, priceTop, priceBot);

  let pLo = Infinity, pHi = -Infinity;
  for (const b of visBars) { pLo = Math.min(pLo, b.l); pHi = Math.max(pHi, b.h); }
  if (!isPane) {
    for (const pl of res.plots || []) {
      if (pl.visible === false || !pl.values) continue;
      for (let i = start; i < bars.length; i++) {
        const v = pl.values[i];
        if (finite(v) && v >= pLo * 0.85 && v <= pHi * 1.15) { pLo = Math.min(pLo, v); pHi = Math.max(pHi, v); }
      }
    }
  }
  const pSpan = pHi - pLo || 1;
  const yPrice = v => priceBot - ((v - pLo) / pSpan) * (priceBot - priceTop);
  ctx.globalAlpha = isPane ? 0.55 : 0.72;
  drawCandles(ctx, visBars, xAt, yPrice, bw);
  ctx.globalAlpha = 1;

  const targetTop = isPane ? priceBot + 8 : priceTop;
  const targetBot = H - padB;
  if (isPane) {
    ctx.strokeStyle = T.border;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(padL, priceBot + 4.5); ctx.lineTo(W - padR, priceBot + 4.5); ctx.stroke();
    drawGrid(ctx, W, H, targetTop, targetBot);
  }

  let vLo = isPane ? Infinity : pLo;
  let vHi = isPane ? -Infinity : pHi;
  if (isPane) {
    for (const pl of res.plots || []) {
      if (!pl.values) continue;
      for (let i = start; i < bars.length; i++) {
        const v = pl.values[i];
        if (finite(v)) { vLo = Math.min(vLo, v); vHi = Math.max(vHi, v); }
        if (pl.type === 'histogram') { vLo = Math.min(vLo, 0); vHi = Math.max(vHi, 0); }
      }
    }
    for (const lv of res.levels || []) if (finite(lv.value)) { vLo = Math.min(vLo, lv.value); vHi = Math.max(vHi, lv.value); }
    if (!isFinite(vLo)) { vLo = 0; vHi = 1; }
  }
  const vSpan = vHi - vLo || 1;
  const yVal = v => targetBot - ((v - vLo) / vSpan) * (targetBot - targetTop);

  if (isPane) {
    for (const lv of res.levels || []) {
      if (!finite(lv.value)) continue;
      const y = Math.round(yVal(lv.value)) + 0.5;
      ctx.strokeStyle = T.axisDim;
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  (res.plots || []).forEach((pl, idx) => {
    if (pl.visible === false || !pl.values) return;
    const col = resolveColor(pl.color || LINE_FALLBACK[idx % LINE_FALLBACK.length]);
    if (pl.type === 'histogram') {
      const base = isPane ? yVal(0) : targetBot;
      for (let i = 0; i < sliceCount; i++) {
        const v = pl.values[start + i];
        if (!finite(v)) continue;
        const y = yVal(v);
        ctx.fillStyle = resolveColor(pl.colors?.[start + i]) || col;
        ctx.fillRect(Math.round(xAt(i) - bw / 2), Math.min(y, base), bw, Math.max(1, Math.abs(base - y)));
      }
    } else if (pl.type === 'candles' && pl.open) {
      for (let i = 0; i < sliceCount; i++) {
        const o = pl.open[start + i], c = pl.values[start + i];
        if (!finite(o) || !finite(c)) continue;
        ctx.fillStyle = resolveColor(pl.colors?.[start + i]) || (c >= o ? T.up : T.down);
        const y0 = yVal(Math.max(o, c)), y1 = yVal(Math.min(o, c));
        ctx.fillRect(Math.round(xAt(i) - bw / 2), y0, bw, Math.max(1, y1 - y0));
      }
    } else if (pl.type === 'dots') {
      for (let i = 0; i < sliceCount; i++) {
        const v = pl.values[start + i];
        if (!finite(v)) continue;
        ctx.fillStyle = resolveColor(pl.colors?.[start + i]) || col;
        ctx.beginPath(); ctx.arc(xAt(i), yVal(v), 2, 0, Math.PI * 2); ctx.fill();
      }
    } else {
      ctx.strokeStyle = col;
      ctx.lineWidth = Math.min(2, pl.width || 1.5);
      ctx.beginPath();
      let pen = false;
      for (let i = 0; i < sliceCount; i++) {
        const v = pl.values[start + i];
        if (!finite(v)) { pen = false; continue; }
        const x = xAt(i), y = yVal(v);
        if (!pen) { ctx.moveTo(x, y); pen = true; } else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  });

  // Shapes (bubbles, lines, boxes)
  for (const s of (res.shapes || []).slice(-60)) {
    if (s.kind === 'circle' || s.kind === 'square') {
      const idx = finite(s.i) ? s.i - start : -1;
      if (idx < 0 || idx >= sliceCount || !finite(s.price)) continue;
      const r = Math.max(3, Math.min(10, (s.size || 8) * 0.45));
      ctx.fillStyle = resolveColor(s.color) || T.up;
      ctx.beginPath();
      ctx.arc(xAt(idx), yVal(s.price), r, 0, Math.PI * 2);
      ctx.fill();
    } else if (s.kind === 'line' && finite(s.i) && finite(s.price)) {
      const i1 = Math.max(0, Math.min(sliceCount - 1, s.i - start));
      const i2 = finite(s.i2) ? Math.max(0, Math.min(sliceCount - 1, s.i2 - start)) : sliceCount - 1;
      ctx.strokeStyle = resolveColor(s.color) || T.line1;
      ctx.lineWidth = 1.25;
      if (s.dash) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(xAt(i1), yVal(s.price));
      ctx.lineTo(xAt(i2), yVal(finite(s.price2) ? s.price2 : s.price));
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
}

/** Deterministic illustrative schematic per visual family using active theme colours (T). */
function drawIllustrativeSchematic(ctx, W, H, family) {
  const padL = 12, padR = 12, padT = 14, padB = 22;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  drawGrid(ctx, W, H, padT, H - padB);

  const pts = [0.68, 0.62, 0.66, 0.56, 0.50, 0.54, 0.44, 0.36, 0.41, 0.31, 0.28, 0.34, 0.24, 0.29, 0.22, 0.18];
  const x = i => padL + (i / (pts.length - 1)) * plotW;
  const y = v => padT + v * plotH;

  const drawMiniCandles = (alpha = 0.5) => {
    ctx.save();
    ctx.globalAlpha = alpha;
    for (let i = 1; i < pts.length; i++) {
      const up = pts[i] < pts[i - 1];
      ctx.fillStyle = up ? T.up : T.down;
      const cx = x(i);
      const top = Math.min(y(pts[i - 1]), y(pts[i]));
      const h = Math.max(4, Math.abs(y(pts[i]) - y(pts[i - 1])));
      ctx.fillRect(cx - 0.5, top - 4, 1, h + 8);
      ctx.fillRect(cx - 3, top, 6, h);
    }
    ctx.restore();
  };

  if (family === 'moving-average' || family === 'trend') {
    drawMiniCandles(0.5);
    ctx.strokeStyle = T.line1; ctx.lineWidth = 2;
    ctx.beginPath();
    pts.forEach((p, i) => { const yy = y(p + 0.04); i ? ctx.lineTo(x(i), yy) : ctx.moveTo(x(i), yy); });
    ctx.stroke();
    ctx.strokeStyle = T.line2; ctx.lineWidth = 1.4;
    ctx.beginPath();
    pts.forEach((p, i) => { const yy = y(Math.min(0.92, p + 0.14)); i ? ctx.lineTo(x(i), yy) : ctx.moveTo(x(i), yy); });
    ctx.stroke();
  } else if (family === 'bands') {
    drawMiniCandles(0.45);
    ctx.fillStyle = T.line1; ctx.globalAlpha = 0.12;
    ctx.beginPath();
    pts.forEach((p, i) => { const yy = y(Math.max(0.05, p - 0.14)); i ? ctx.lineTo(x(i), yy) : ctx.moveTo(x(i), yy); });
    for (let i = pts.length - 1; i >= 0; i--) ctx.lineTo(x(i), y(Math.min(0.95, pts[i] + 0.16)));
    ctx.closePath(); ctx.fill(); ctx.globalAlpha = 1;
    for (const [off, col] of [[-0.14, T.line1], [0.01, T.line2], [0.16, T.line1]]) {
      ctx.strokeStyle = col; ctx.lineWidth = 1.4; ctx.beginPath();
      pts.forEach((p, i) => { const yy = y(Math.max(0.05, Math.min(0.95, p + off))); i ? ctx.lineTo(x(i), yy) : ctx.moveTo(x(i), yy); });
      ctx.stroke();
    }
  } else if (family === 'oscillator' || family === 'macd') {
    for (const lvl of [0.25, 0.5, 0.75]) {
      ctx.strokeStyle = T.axisDim; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(padL, y(lvl)); ctx.lineTo(W - padR, y(lvl)); ctx.stroke();
    }
    ctx.setLineDash([]);
    if (family === 'macd') {
      const midY = y(0.55);
      pts.forEach((p, i) => {
        const d = (0.45 - p) * plotH * 0.85;
        ctx.fillStyle = d >= 0 ? T.up : T.down; ctx.globalAlpha = 0.55;
        ctx.fillRect(x(i) - 3, d >= 0 ? midY - d : midY, 6, Math.max(2, Math.abs(d)));
      });
      ctx.globalAlpha = 1;
    }
    ctx.strokeStyle = T.line4; ctx.lineWidth = 1.8;
    ctx.beginPath();
    pts.forEach((p, i) => { const osc = 0.5 + Math.sin(i * 0.65) * 0.34; i ? ctx.lineTo(x(i), y(osc)) : ctx.moveTo(x(i), y(osc)); });
    ctx.stroke();
  } else if (family === 'profile' || family === 'tpo' || family === 'exposure' || family === 'depth') {
    const widths = [0.18, 0.3, 0.52, 0.76, 0.94, 0.82, 0.62, 0.44, 0.28, 0.16];
    const rh = Math.floor(plotH / widths.length) - 2;
    widths.forEach((w, i) => {
      const yy = padT + i * (rh + 2);
      const bw = w * plotW * 0.68;
      ctx.fillStyle = i === 4 ? T.accent : (i < 5 ? T.up : T.down);
      ctx.globalAlpha = i === 4 ? 0.9 : 0.45;
      ctx.fillRect(padL, yy, bw, Math.max(3, rh));
    });
    ctx.globalAlpha = 1;
    ctx.strokeStyle = T.accent; ctx.lineWidth = 1.3; ctx.setLineDash([4, 3]);
    const pocY = padT + 4 * (rh + 2) + rh / 2;
    ctx.beginPath(); ctx.moveTo(padL, pocY); ctx.lineTo(W - padR, pocY); ctx.stroke();
    ctx.setLineDash([]);
  } else if (family === 'heatmap') {
    const rows = 8, cols = 14;
    const cw = plotW / cols, rh = plotH / rows;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const band = r === 2 || r === 5 ? 0.75 : 0.18 + ((r * 7 + c * 3) % 5) * 0.08;
        ctx.fillStyle = r === 2 ? T.warn : r === 5 ? T.line5 : T.line1;
        ctx.globalAlpha = band * 0.55;
        ctx.fillRect(padL + c * cw, padT + r * rh, cw - 1, rh - 1);
      }
    }
    ctx.globalAlpha = 1;
    drawMiniCandles(0.85);
  } else if (family === 'bubbles') {
    drawMiniCandles(0.45);
    for (const [i, rad, buy] of [[3, 8, false], [6, 12, true], [10, 10, true], [13, 14, false]]) {
      ctx.fillStyle = buy ? T.up : T.down; ctx.globalAlpha = 0.35;
      ctx.beginPath(); ctx.arc(x(i), y(pts[i]), rad, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = 0.9; ctx.strokeStyle = buy ? T.up : T.down; ctx.lineWidth = 1.5; ctx.stroke();
    }
    ctx.globalAlpha = 1;
  } else if (family === 'zones' || family === 'structure') {
    drawMiniCandles(0.65);
    ctx.fillStyle = T.up; ctx.globalAlpha = 0.18;
    ctx.fillRect(padL + plotW * 0.18, y(0.66), plotW * 0.75, 16);
    ctx.fillStyle = T.down; ctx.globalAlpha = 0.18;
    ctx.fillRect(padL + plotW * 0.42, y(0.18), plotW * 0.52, 14);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = T.line2; ctx.lineWidth = 1.2; ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(padL, y(0.45)); ctx.lineTo(W - padR, y(0.45)); ctx.stroke();
    ctx.setLineDash([]);
  } else if (family === 'footprint') {
    const cols = 4, rows = 6;
    const cw = (plotW - 18) / cols, rh = plotH / rows;
    for (let c = 0; c < cols; c++) {
      const x0 = padL + c * (cw + 6);
      for (let r = 0; r < rows; r++) {
        const yy = padT + r * rh;
        const sell = ((c + 1) * (r + 2) * 7) % 10 + 2;
        const buy = ((c + 2) * (r + 1) * 5) % 10 + 2;
        ctx.fillStyle = T.down; ctx.globalAlpha = 0.25;
        ctx.fillRect(x0, yy + 1, (sell / 14) * (cw * 0.46), rh - 2);
        ctx.fillStyle = T.up; ctx.globalAlpha = 0.35;
        ctx.fillRect(x0 + cw * 0.5, yy + 1, (buy / 14) * (cw * 0.46), rh - 2);
      }
    }
    ctx.globalAlpha = 1;
  } else {
    // volume / delta histogram
    const base = family === 'delta' ? y(0.52) : H - padB;
    pts.forEach((p, i) => {
      const up = i % 3 !== 0;
      const h = (0.2 + ((i * 5) % 7) * 0.08) * plotH * (family === 'delta' ? 0.55 : 0.9);
      ctx.fillStyle = up ? T.up : T.down;
      ctx.globalAlpha = 0.72;
      ctx.fillRect(x(i) - 4, family === 'delta' && !up ? base : base - h, 8, Math.max(3, h));
    });
    ctx.globalAlpha = 1;
  }
}

/**
 * Render an indicator preview onto `canvas`.
 * Returns { mode: 'live' | 'illustrative', caption: string }.
 */
export function renderIndicatorPreview(canvas, entry, chartContext = null) {
  if (!canvas || typeof canvas.getContext !== 'function') {
    return { mode: 'illustrative', caption: 'Illustrative preview' };
  }
  const W = canvas.clientWidth || 320;
  const H = canvas.clientHeight || 136;
  const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
  canvas.width = Math.max(1, Math.round(W * dpr));
  canvas.height = Math.max(1, Math.round(H * dpr));

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = T.bg;
  ctx.fillRect(0, 0, W, H);

  const liveRes = computePreviewResult(entry, chartContext);
  if (liveRes) {
    drawLivePreview(ctx, W, H, entry, chartContext.bars, liveRes);
    const sym = chartContext.symbol ? ` (${chartContext.symbol})` : '';
    return { mode: 'live', caption: `Live preview on loaded chart${sym}` };
  }

  const family = indicatorArtworkFamily(entry || {});
  drawIllustrativeSchematic(ctx, W, H, family);
  return { mode: 'illustrative', caption: 'Illustrative preview' };
}
