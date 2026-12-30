// Shared look of the small boxes drawn on the chart: tooltips, readout tables, value tags and pane messages.
import { T, font } from './theme.js';

export const BOX_RADIUS = 6, TAG_RADIUS = 3;

export function roundRectPath(ctx, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
export function roundRectFill(ctx, x, y, w, h, r) { roundRectPath(ctx, x, y, w, h, r); ctx.fill(); }

/** Background and outline for a tooltip or readout. */
export function drawBox(ctx, x, y, w, h) {
  roundRectPath(ctx, x, y, w, h, BOX_RADIUS);
  ctx.fillStyle = T.tooltip; ctx.fill();
  ctx.strokeStyle = T.border; ctx.lineWidth = 1; ctx.stroke();
}

/** One quiet line in the middle of a pane that has nothing to draw. */
export function drawPaneMessage(ctx, pane, width, text) {
  if (!text || pane.h < 56) return;
  ctx.font = font(12, 500); ctx.fillStyle = T.text2; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, width / 2, pane.top + pane.h / 2 + 6, Math.max(40, width - 32));
  ctx.textAlign = 'left';
}
