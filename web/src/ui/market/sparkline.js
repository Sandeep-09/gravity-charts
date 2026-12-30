// Theme-aware Canvas 2D sparkline and symbol preview chart renderer.
// Never invents data: returns false when fewer than 2 valid bars exist.
import { T, font, isLightTheme } from '../../chart/theme.js';
import { fmtPrice, fmtDate } from '../../util.js';
import { parseColor } from '../../indicators/lib/color.js';

function rgbOf(color, fallback) {
  if (Array.isArray(color)) return [color[0], color[1], color[2]];
  const p = parseColor(color);
  return p ? [p[0], p[1], p[2]] : fallback;
}

/**
 * Draw a compact sparkline or symbol preview chart on `canvas`.
 * Returns `true` if drawn, `false` if bars are missing/insufficient.
 */
export function drawSparkline(canvas, bars, {
  prevClose = null,
  changePct = null,
  decimals = 2,
  tz = 'UTC',
  showAxis = false,
  theme = T,
} = {}) {
  if (!canvas || !Array.isArray(bars) || bars.length < 2) return false;
  const closes = [];
  for (const b of bars) {
    if (b && Number.isFinite(b.t) && Number.isFinite(b.c)) closes.push(b);
  }
  if (closes.length < 2) return false;

  const rect = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : { width: canvas.width, height: canvas.height };
  const W = Math.floor(rect.width || canvas.clientWidth || 160);
  const H = Math.floor(rect.height || canvas.clientHeight || 56);
  if (W < 4 || H < 4) return false;

  const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const padL = showAxis ? 8 : 3;
  const padR = showAxis ? 58 : 4;
  const padT = showAxis ? 10 : 5;
  const padB = showAxis ? 20 : 5;
  const plotW = Math.max(4, W - padL - padR);
  const plotH = Math.max(4, H - padT - padB);

  const baseline = Number.isFinite(prevClose) ? prevClose : closes[0].c;
  let minP = Infinity, maxP = -Infinity;
  for (const b of closes) {
    if (b.c < minP) minP = b.c;
    if (b.c > maxP) maxP = b.c;
  }
  if (Number.isFinite(baseline) && showAxis) {
    minP = Math.min(minP, baseline);
    maxP = Math.max(maxP, baseline);
  }
  const span = maxP - minP;
  const lo = span > 0 ? minP - span * 0.08 : minP - 1;
  const hi = span > 0 ? maxP + span * 0.08 : maxP + 1;

  const xOf = i => padL + (i / (closes.length - 1)) * plotW;
  const yOf = p => padT + (1 - (p - lo) / (hi - lo)) * plotH;

  const delta = changePct != null && Number.isFinite(changePct) ? changePct : (closes[closes.length - 1].c - baseline);
  const light = theme.bg === '#ffffff' || (theme === T && isLightTheme());
  const strokeRgb = delta > 0
    ? rgbOf(theme.statsPositive || theme.up, light ? [17, 157, 125] : [16, 121, 45])
    : delta < 0
      ? rgbOf(theme.statsNegative || theme.down, light ? [233, 60, 50] : [186, 38, 57])
      : rgbOf(theme.text2, [151, 154, 165]);
  const stroke = `rgb(${strokeRgb[0]}, ${strokeRgb[1]}, ${strokeRgb[2]})`;

  // Optional horizontal grid and reference baseline
  if (showAxis) {
    ctx.strokeStyle = theme.grid || 'rgba(128,128,128,0.12)';
    ctx.lineWidth = 1;
    for (const frac of [0, 0.5, 1]) {
      const gy = Math.round(padT + frac * plotH) + 0.5;
      ctx.beginPath(); ctx.moveTo(padL, gy); ctx.lineTo(padL + plotW, gy); ctx.stroke();
    }
  }

  if (Number.isFinite(baseline) && baseline >= lo && baseline <= hi) {
    const by = Math.round(yOf(baseline)) + 0.5;
    ctx.save();
    ctx.strokeStyle = theme.axisDim || theme.text2 || '#666';
    ctx.globalAlpha = 0.55;
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, by);
    ctx.lineTo(padL + plotW, by);
    ctx.stroke();
    ctx.restore();
  }

  // Area fill under the line
  const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
  grad.addColorStop(0, `rgba(${strokeRgb[0]}, ${strokeRgb[1]}, ${strokeRgb[2]}, ${light ? 0.22 : 0.26})`);
  grad.addColorStop(1, `rgba(${strokeRgb[0]}, ${strokeRgb[1]}, ${strokeRgb[2]}, 0.01)`);
  ctx.beginPath();
  ctx.moveTo(xOf(0), yOf(closes[0].c));
  for (let i = 1; i < closes.length; i++) ctx.lineTo(xOf(i), yOf(closes[i].c));
  ctx.lineTo(xOf(closes.length - 1), padT + plotH);
  ctx.lineTo(xOf(0), padT + plotH);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();

  // Crisp price polyline
  ctx.beginPath();
  ctx.moveTo(xOf(0), yOf(closes[0].c));
  for (let i = 1; i < closes.length; i++) ctx.lineTo(xOf(i), yOf(closes[i].c));
  ctx.strokeStyle = stroke;
  ctx.lineWidth = showAxis ? 1.75 : 1.4;
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Latest dot
  const lx = xOf(closes.length - 1), ly = yOf(closes[closes.length - 1].c);
  ctx.beginPath();
  ctx.arc(lx, ly, showAxis ? 3 : 2.2, 0, Math.PI * 2);
  ctx.fillStyle = stroke;
  ctx.fill();

  if (showAxis) {
    ctx.font = font(10, 500);
    ctx.fillStyle = theme.text2 || '#888';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(fmtPrice(maxP, decimals), padL + plotW + 6, padT + 4);
    ctx.fillText(fmtPrice(minP, decimals), padL + plotW + 6, padT + plotH - 4);

    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillText(fmtDate(closes[0].t, tz), padL, padT + plotH + 5);
    ctx.textAlign = 'right';
    ctx.fillText(fmtDate(closes[closes.length - 1].t, tz), padL + plotW, padT + plotH + 5);
  }

  return true;
}
