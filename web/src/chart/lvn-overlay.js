import { T, font } from './theme.js';
import { fmtPrice } from '../util.js';

// Each locked zone is drawn from the bar where it was locked to the session end (or the right edge).
export function drawLVNZones(ch, ctx, pane) {
  const layer = ch.lvnLayer, o = ch.studyIn('lvn');
  if (!layer || !ch.bars.length) return;
  ctx.save();
  const stale = layer.status === 'stale';
  const lastT = ch.bars[ch.bars.length - 1].t;
  const xEnd = layer.range && lastT >= layer.range.sessionEnd ? Math.min(ch.plotW, ch.xAtTime(layer.range.sessionEnd)) : ch.plotW;
  let previousLabel = -Infinity;
  for (const zone of [...layer.zones()].sort((a, b) => b.hi - a.hi)) {
    const top = Math.max(pane.top, ch.y(pane, zone.hi + ch.tick / 2));
    const bottom = Math.min(pane.top + pane.h, ch.y(pane, zone.lo - ch.tick / 2));
    const x = Math.max(0, Math.min(xEnd, ch.xAtTime(zone.from)));
    if (bottom <= top || x >= xEnd) continue;
    ctx.fillStyle = T.lvn;
    ctx.globalAlpha = o.opacity * (stale ? .45 : 1);
    ctx.fillRect(x, top, xEnd - x, bottom - top);
    ctx.globalAlpha = stale ? .3 : .6; ctx.strokeStyle = T.lvn; ctx.lineWidth = 1;
    ctx.setLineDash(stale ? [4, 3] : [3, 3]); ctx.beginPath();
    ctx.moveTo(x, top); ctx.lineTo(xEnd, top); ctx.moveTo(x, bottom); ctx.lineTo(xEnd, bottom); ctx.stroke();
    const y = Math.max(pane.top + 30, Math.min(pane.top + pane.h - 8, (top + bottom) / 2));
    if (o.showLabels && y - previousLabel > 15) {
      ctx.globalAlpha = stale ? .5 : .95; ctx.font = font(10); ctx.fillStyle = T.lvn;
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(`LVN ${fmtPrice(zone.lo, ch.decimals)}–${fmtPrice(zone.hi, ch.decimals)}`, xEnd - 8, y);
      previousLabel = y;
    }
  }
  ctx.globalAlpha = .95; ctx.fillStyle = T.lvn; ctx.font = font(10);
  ctx.textAlign = 'right'; ctx.textBaseline = 'top';
  ctx.fillText(`LVN · ${layer.label()}`, ch.plotW - 8, pane.top + 8);
  ctx.restore();
}
