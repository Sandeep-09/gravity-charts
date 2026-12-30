// Canvas 2D live mini-chart preview and compact theme card thumbnails,
// with optional real-time colour-vision deficiency simulation.
import { escapeHTML } from '../../util.js';
import { simulateCVD } from './color-math.js';

// Deterministic synthetic 28-bar OHLCV series for theme preview (never real market data).
export const PREVIEW_BARS = Object.freeze([
  { o: 100.0, h: 101.4, l: 99.3, c: 101.1, v: 42 },
  { o: 101.1, h: 102.2, l: 100.6, c: 101.9, v: 55 },
  { o: 101.9, h: 102.5, l: 100.8, c: 101.0, v: 48 },
  { o: 101.0, h: 101.5, l: 99.8, c: 100.2, v: 63 },
  { o: 100.2, h: 101.2, l: 99.7, c: 100.9, v: 39 },
  { o: 100.9, h: 102.6, l: 100.7, c: 102.4, v: 71 },
  { o: 102.4, h: 103.5, l: 102.0, c: 103.2, v: 84 },
  { o: 103.2, h: 103.9, l: 102.4, c: 102.7, v: 52 },
  { o: 102.7, h: 103.1, l: 101.6, c: 101.8, v: 66 },
  { o: 101.8, h: 102.4, l: 101.1, c: 101.5, v: 45 },
  { o: 101.5, h: 102.8, l: 101.3, c: 102.5, v: 58 },
  { o: 102.5, h: 103.8, l: 102.3, c: 103.6, v: 77 },
  { o: 103.6, h: 104.8, l: 103.2, c: 104.5, v: 92 },
  { o: 104.5, h: 105.1, l: 103.9, c: 104.1, v: 61 },
  { o: 104.1, h: 104.6, l: 102.9, c: 103.1, v: 74 },
  { o: 103.1, h: 103.7, l: 102.3, c: 102.6, v: 50 },
  { o: 102.6, h: 103.4, l: 102.2, c: 103.3, v: 44 },
  { o: 103.3, h: 104.5, l: 103.0, c: 104.3, v: 69 },
  { o: 104.3, h: 105.4, l: 104.0, c: 105.2, v: 88 },
  { o: 105.2, h: 106.0, l: 104.8, c: 105.7, v: 96 },
  { o: 105.7, h: 106.2, l: 104.6, c: 104.9, v: 73 },
  { o: 104.9, h: 105.3, l: 103.8, c: 104.2, v: 64 },
  { o: 104.2, h: 104.9, l: 103.7, c: 104.7, v: 51 },
  { o: 104.7, h: 105.9, l: 104.4, c: 105.6, v: 79 },
  { o: 105.6, h: 106.8, l: 105.3, c: 106.5, v: 91 },
  { o: 106.5, h: 107.1, l: 105.8, c: 106.1, v: 62 },
  { o: 106.1, h: 106.9, l: 105.7, c: 106.7, v: 70 },
  { o: 106.7, h: 107.6, l: 106.4, c: 107.3, v: 86 },
]);

function movingAverage(bars, period) {
  return bars.map((_, i) => {
    const start = Math.max(0, i - period + 1);
    let sum = 0;
    for (let j = start; j <= i; j++) sum += bars[j].c;
    return sum / (i - start + 1);
  });
}

const MA_FAST = movingAverage(PREVIEW_BARS, 5);
const MA_SLOW = movingAverage(PREVIEW_BARS, 12);

/**
 * Paint a crisp live trading chart preview onto `canvas` using `tokens`.
 * Supports optional CVD simulation ('normal' | 'protanopia' | 'deuteranopia' | 'tritanopia').
 */
export function renderThemePreview(canvas, tokens, opts = {}) {
  if (!canvas || typeof canvas.getContext !== 'function' || !tokens) return false;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;

  const cvd = opts.cvd && opts.cvd !== 'normal' ? opts.cvd : 'normal';
  const col = c => (cvd === 'normal' ? c : simulateCVD(c, cvd));

  const dpr = opts.dpr || (typeof globalThis.devicePixelRatio === 'number' ? globalThis.devicePixelRatio : 1);
  const W = opts.width || canvas.clientWidth || Math.round((canvas.width || 360) / dpr) || 360;
  const H = opts.height || canvas.clientHeight || Math.round((canvas.height || 210) / dpr) || 210;
  if (canvas.width !== Math.round(W * dpr)) canvas.width = Math.round(W * dpr);
  if (canvas.height !== Math.round(H * dpr)) canvas.height = Math.round(H * dpr);

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const axisW = 54;
  const timeH = 22;
  const plotW = Math.max(80, W - axisW);
  const plotH = Math.max(60, H - timeH);
  const padTop = 18;
  const padBot = 14;
  const bars = opts.bars || PREVIEW_BARS;

  let lo = Infinity, hi = -Infinity, maxVol = 1;
  for (const b of bars) {
    if (b.l < lo) lo = b.l;
    if (b.h > hi) hi = b.h;
    if (b.v > maxVol) maxVol = b.v;
  }
  const span = Math.max(0.5, hi - lo);
  lo -= span * 0.1;
  hi += span * 0.08;
  const yOf = p => padTop + (1 - (p - lo) / (hi - lo)) * (plotH - padTop - padBot);
  const stepX = (plotW - 22) / bars.length;
  const xOf = i => 10 + (i + 0.5) * stepX;

  // 1. Background
  ctx.fillStyle = col(tokens.bg);
  ctx.fillRect(0, 0, W, H);

  // 2. Grid lines
  const gridSteps = 4;
  ctx.fillStyle = col(tokens.grid);
  for (let i = 1; i <= gridSteps; i++) {
    const p = lo + ((hi - lo) * i) / (gridSteps + 1);
    ctx.fillRect(0, Math.round(yOf(p)), plotW, 1);
  }

  // 3. Session divider
  const sessX = Math.round(xOf(13) - stepX / 2) + 0.5;
  ctx.strokeStyle = col(tokens.sessionMark);
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(sessX, 0);
  ctx.lineTo(sessX, plotH);
  ctx.stroke();
  ctx.setLineDash([]);

  // 4. Compact volume profile bars along right edge
  if (opts.showProfile !== false) {
    const bins = 9;
    const binH = (plotH - padTop - padBot) / bins;
    const weights = [0.22, 0.38, 0.55, 0.72, 1.0, 0.82, 0.64, 0.45, 0.28];
    const buyShare = [0.4, 0.48, 0.55, 0.6, 0.54, 0.62, 0.58, 0.44, 0.5];
    const maxProfW = Math.min(44, plotW * 0.16);
    for (let k = 0; k < bins; k++) {
      const y = padTop + k * binH + 1;
      const bw = weights[k] * maxProfW;
      const buyW = bw * buyShare[k];
      const sellW = bw - buyW;
      ctx.fillStyle = col(k === 4 ? tokens.vpBuyPoc : tokens.vpBuy);
      ctx.fillRect(plotW - bw - 2, y, buyW, Math.max(2, binH - 2));
      ctx.fillStyle = col(k === 4 ? tokens.vpSellPoc : tokens.vpSell);
      ctx.fillRect(plotW - sellW - 2, y, sellW, Math.max(2, binH - 2));
      if (k === 4) {
        ctx.fillStyle = col(tokens.vpPoc);
        ctx.fillRect(plotW - bw - 2, Math.round(y + binH / 2), bw, 1.5);
      }
    }
  }

  // 5. Volume histogram
  if (opts.showVolume !== false) {
    const volH = plotH * 0.2;
    const bw = Math.max(2, Math.floor(stepX * 0.65));
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const h = Math.max(2, (b.v / maxVol) * volH);
      ctx.fillStyle = col(b.c >= b.o ? tokens.upVol : tokens.downVol);
      ctx.fillRect(Math.round(xOf(i) - bw / 2), Math.round(plotH - h), bw, Math.round(h));
    }
  }

  // 6. Candles
  const cw = Math.max(3, Math.floor(stepX * 0.66));
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const up = b.c >= b.o;
    const xc = Math.round(xOf(i));
    const yh = yOf(b.h), yl = yOf(b.l), yo = yOf(b.o), yc = yOf(b.c);
    const top = Math.min(yo, yc);
    const bh = Math.max(1.5, Math.abs(yc - yo));
    ctx.fillStyle = col(up ? tokens.up : tokens.down);
    ctx.fillRect(xc, Math.round(yh), 1, Math.max(1, Math.round(yl - yh)));
    ctx.fillRect(Math.round(xc - cw / 2), Math.round(top), cw, Math.max(2, Math.round(bh)));
  }

  // 7. Indicator lines (theme roles line1, line2, warn)
  if (opts.showLines !== false) {
    const drawLine = (vals, color, dash = null) => {
      ctx.strokeStyle = col(color);
      ctx.lineWidth = 1.4;
      ctx.lineJoin = 'round';
      ctx.setLineDash(dash || []);
      ctx.beginPath();
      vals.forEach((v, i) => {
        const x = xOf(i), y = yOf(v);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    };
    drawLine(MA_FAST, tokens.line1);
    drawLine(MA_SLOW, tokens.line2);
    // Drawing ray / trendline accent sample
    ctx.strokeStyle = col(tokens.drawing);
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(xOf(3), yOf(bars[3].l));
    ctx.lineTo(xOf(21), yOf(bars[21].l));
    ctx.stroke();
    // Warning level dotted line
    const warnY = Math.round(yOf(105.8)) + 0.5;
    ctx.strokeStyle = col(tokens.warn);
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(10, warnY);
    ctx.lineTo(plotW - 4, warnY);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // 8. Crosshair sample
  const chIdx = 19;
  const chX = Math.round(xOf(chIdx)) + 0.5;
  const chY = Math.round(yOf(bars[chIdx].c)) + 0.5;
  ctx.strokeStyle = col(tokens.cross);
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(chX, 0); ctx.lineTo(chX, plotH);
  ctx.moveTo(0, chY); ctx.lineTo(plotW, chY);
  ctx.stroke();
  ctx.setLineDash([]);

  // 9. Last price line + tag
  const last = bars[bars.length - 1];
  const lastUp = last.c >= last.o;
  const lastY = Math.round(yOf(last.c)) + 0.5;
  ctx.strokeStyle = col(lastUp ? tokens.lastUp : tokens.lastDown);
  ctx.setLineDash([2.5, 2.5]);
  ctx.beginPath();
  ctx.moveTo(0, lastY);
  ctx.lineTo(plotW, lastY);
  ctx.stroke();
  ctx.setLineDash([]);

  // 10. Frame borders
  ctx.fillStyle = col(tokens.border);
  ctx.fillRect(plotW, 0, 1, H);
  ctx.fillRect(0, plotH, W, 1);

  // 11. Price axis labels + last price tag
  ctx.font = `500 10px ${tokens.font}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = col(tokens.axisMajor);
  for (let i = 1; i <= gridSteps; i++) {
    const p = lo + ((hi - lo) * i) / (gridSteps + 1);
    ctx.fillText(p.toFixed(1), plotW + 7, yOf(p));
  }
  // Last price tag
  const tagY = Math.max(8, Math.min(plotH - 10, lastY));
  ctx.fillStyle = col(lastUp ? tokens.tagUp : tokens.tagDown);
  ctx.fillRect(plotW + 1, Math.round(tagY - 8), axisW - 2, 16);
  ctx.fillStyle = col(tokens.tagText);
  ctx.font = `600 10px ${tokens.font}`;
  ctx.fillText(last.c.toFixed(1), plotW + 7, tagY);

  // Crosshair time label
  const tlW = 46;
  const tlX = Math.max(2, Math.min(plotW - tlW - 2, Math.round(chX - tlW / 2)));
  ctx.fillStyle = col(tokens.crossLabel);
  ctx.fillRect(tlX, plotH + 2, tlW, timeH - 4);
  ctx.fillStyle = col(tokens.crossLabelText);
  ctx.textAlign = 'center';
  ctx.font = `600 9.5px ${tokens.font}`;
  ctx.fillText('11:35', tlX + tlW / 2, plotH + timeH / 2);

  // Time axis labels
  ctx.fillStyle = col(tokens.timeText);
  ctx.font = `500 9.5px ${tokens.font}`;
  ctx.fillText('09:30', xOf(3), plotH + timeH / 2);
  ctx.fillText('10:45', xOf(12), plotH + timeH / 2);

  // Top-left synthetic legend strip
  ctx.textAlign = 'left';
  ctx.font = `600 10.5px ${tokens.font}`;
  ctx.fillStyle = col(tokens.text);
  const title = opts.label || 'SYNTH · 5m';
  ctx.fillText(title, 8, 10);
  ctx.font = `500 10px ${tokens.font}`;
  ctx.fillStyle = col(tokens.text2);
  ctx.fillText(`O ${last.o.toFixed(1)}  C ${last.c.toFixed(1)}`, 8 + Math.min(115, title.length * 6.5 + 10), 10);

  ctx.restore();
  return true;
}

/** Compact HTML/SVG thumbnail swatch for a theme gallery card. All attributes escaped. */
export function themeCardSwatchHTML(def) {
  const c = def.canvas;
  const bg = escapeHTML(c.bg);
  const grid = escapeHTML(c.border);
  const up = escapeHTML(c.up);
  const down = escapeHTML(c.down);
  const accent = escapeHTML(c.accent);
  const line1 = escapeHTML(c.line1);
  const line2 = escapeHTML(c.line2);
  const line3 = escapeHTML(c.line3);
  const line4 = escapeHTML(c.line4);
  return `<svg class="th-swatch-svg" viewBox="0 0 120 56" width="120" height="56" aria-hidden="true">
    <rect width="120" height="56" rx="6" fill="${bg}"/>
    <line x1="0" y1="18" x2="120" y2="18" stroke="${grid}" stroke-width="0.7" opacity="0.6"/>
    <line x1="0" y1="36" x2="120" y2="36" stroke="${grid}" stroke-width="0.7" opacity="0.6"/>
    <rect x="13" y="25" width="1.5" height="20" fill="${down}"/>
    <rect x="10" y="29" width="7.5" height="11" rx="1" fill="${down}"/>
    <rect x="27" y="20" width="1.5" height="21" fill="${up}"/>
    <rect x="24" y="23" width="7.5" height="13" rx="1" fill="${up}"/>
    <rect x="41" y="15" width="1.5" height="20" fill="${up}"/>
    <rect x="38" y="18" width="7.5" height="12" rx="1" fill="${up}"/>
    <rect x="55" y="19" width="1.5" height="19" fill="${down}"/>
    <rect x="52" y="23" width="7.5" height="10" rx="1" fill="${down}"/>
    <rect x="69" y="11" width="1.5" height="22" fill="${up}"/>
    <rect x="66" y="14" width="7.5" height="14" rx="1" fill="${up}"/>
    <rect x="83" y="14" width="1.5" height="18" fill="${down}"/>
    <rect x="80" y="17" width="7.5" height="9" rx="1" fill="${down}"/>
    <rect x="97" y="8" width="1.5" height="20" fill="${up}"/>
    <rect x="94" y="11" width="7.5" height="12" rx="1" fill="${up}"/>
    <path d="M8 38 L28 31 L42 25 L56 27 L70 20 L84 21 L98 14 L112 12" fill="none" stroke="${accent}" stroke-width="1.4" stroke-linecap="round"/>
    <circle cx="14" cy="49" r="2.5" fill="${line1}"/>
    <circle cx="23" cy="49" r="2.5" fill="${line2}"/>
    <circle cx="32" cy="49" r="2.5" fill="${line3}"/>
    <circle cx="41" cy="49" r="2.5" fill="${line4}"/>
  </svg>`;
}
