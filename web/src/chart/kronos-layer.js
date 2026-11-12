import { T, font } from './theme.js';
import { fmtPrice } from '../util.js';

// The API returns ISO timestamps; the chart's x scale speaks epoch ms.
// A timestamp without an offset is UTC (the API is UTC-based); JS would otherwise
// read it as local time and shift the whole forecast by the browser's offset.
const ms = (t) => {
  if (typeof t === 'number') return t;
  const hasZone = /([zZ]|[+-]\d{2}:?\d{2})$/.test(t);
  return Date.parse(hasZone ? t : `${t}Z`);
};

// Kronos forecast: a translucent high/low band and a dashed close path drawn past the
// last candle. Purely presentational — the numbers come from /api/kronos.
export function drawKronos(ch, ctx, pane) {
  const k = ch.kronos;
  if (!k) return;
  if (k.status === 'error') {
    ctx.save();
    ctx.globalAlpha = .8;
    ctx.font = font(10);
    ctx.fillStyle = T.axisDim;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText(`Kronos: unavailable \u2014 ${k.error || 'error'}`, ch.plotW - 8, pane.top + 22);
    ctx.restore();
    return;
  }
  if (k.status !== 'ready' || !k.forecast || !k.forecast.length) return;
  const o = ch.studyIn('kronos');
  const pts = k.forecast;

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, pane.top, ch.plotW, pane.h);
  ctx.clip();

  // band: high path left to right, then low path back
  ctx.beginPath();
  pts.forEach((p, i) => {
    const x = ch.xAtTime(ms(p.t)), y = ch.y(pane, p.high);
    if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
  });
  for (let i = pts.length - 1; i >= 0; i--) {
    ctx.lineTo(ch.xAtTime(ms(pts[i].t)), ch.y(pane, pts[i].low));
  }
  ctx.closePath();
  ctx.globalAlpha = o.opacity;
  ctx.fillStyle = T.drawing;
  ctx.fill();

  // dashed close path, joined to the last real candle
  ctx.globalAlpha = .95;
  ctx.strokeStyle = T.drawing;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  let started = false;
  if (ch.bars.length) {
    const last = ch.bars[ch.bars.length - 1];
    ctx.moveTo(ch.xAtTime(ms(last.t)), ch.y(pane, last.c));
    started = true;
  }
  for (const p of pts) {
    const x = ch.xAtTime(ms(p.t)), y = ch.y(pane, p.close);
    if (started) ctx.lineTo(x, y); else { ctx.moveTo(x, y); started = true; }
  }
  ctx.stroke();
  ctx.setLineDash([]);

  // label, same corner convention as the LVN overlay
  const pct = k.summary && Number.isFinite(k.summary.pred_return_pct)
    ? ` ${k.summary.pred_return_pct > 0 ? '+' : ''}${k.summary.pred_return_pct}%`
    : '';
  const tfLabel = ch.tfms >= 3600000 ? '1h' : '5m';
  ctx.globalAlpha = .95;
  ctx.font = font(10);
  ctx.fillStyle = T.drawing;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';
  ctx.fillText(`Kronos ${pts.length}x${tfLabel}${pct}`, ch.plotW - 8, pane.top + 22);
  if (k.band && Number.isFinite(k.band.low) && Number.isFinite(k.band.high)) {
    ctx.globalAlpha = .7;
    ctx.fillText(`${fmtPrice(k.band.low, ch.decimals)}–${fmtPrice(k.band.high, ch.decimals)}`,
      ch.plotW - 8, pane.top + 34);
  }

  ctx.restore();
}
