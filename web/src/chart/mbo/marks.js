import { T, font } from '../theme.js';
import { store } from '../../util.js';
import { matchesAlert } from './rules.js';

export const defaults = Object.freeze({ icebergs: 'off', minConf: .7, badge: false,
  sweeps: false, orders: false, minSize: 50, absorption: false });
export const readSettings = () => ({ ...defaults, ...store.get('mbo', {}) });
export const saveSettings = value => store.set('mbo', value);

export function capability(key, state) {
  const tool = state.tools?.[key === 'absorption' ? 'flow' : key];
  const mode = tool?.mode || state.mode;
  if (state.mode === 'unavailable' || mode === 'unavailable' || !mode ||
      (key === 'orders' && mode !== 'exact')) {
    return { disabled: true, reason: tool?.reason || state.reason ||
      (!mode ? 'Waiting for capabilities' : 'Order data unavailable') };
  }
  return { disabled: false, reason: mode === 'estimate' || key === 'absorption' ? 'estimate' : '' };
}

const toolNames = { iceberg: 'icebergs', sweep: 'sweeps', order: 'orders', absorption: 'absorption' };
export function visible(e, options, state) {
  const key = toolNames[e.k];
  if (!key || !options[key] || capability(key, state).disabled) return false;
  if (e.k === 'iceberg') return options.icebergs !== 'off' && matchesAlert(e, { minConf: options.minConf });
  if (e.k === 'order') return matchesAlert(e, { minSize: options.minSize, exactOnly: true });
  return true;
}

export function describe(e) {
  const resting = e.k === 'iceberg' || e.k === 'absorption';
  const side = resting ? (e.side === 1 ? 'Bid' : 'Ask') : (e.side === 1 ? 'Buy' : 'Sell');
  const suffix = e.estimate || e.status === 'possible' ? ' · estimate' : '';
  switch (e.k) {
    case 'iceberg': return [side + ' iceberg · ' + e.status + suffix,
      e.refills + ' refills · ' + e.shown + ' shown · ≥' + e.hidden + ' hidden',
      e.size + ' traded · ' + Math.round(e.conf * 100) + '% confidence'];
    case 'sweep': return [side + ' sweep' + suffix, e.size + ' across ' + e.prices + ' prices'];
    case 'order': return [side + ' order · ' + e.size + ' in ' + e.fills + ' fills',
      e.ordinary + ' ordinary · ' + e.iceberg + ' iceberg', e.hidden + ' hidden'];
    case 'absorption': return [side + ' absorption' + suffix, e.size + ' traded · depth ' + e.start + ' → ' + e.finish];
  }
}

// x takes epoch ms, y takes ticks. Draw after axes so badges can use the margin.
export function drawMarks(ctx, { x, y, top, height, width, price }, state, options) {
  const hits = [], badges = [];
  const bottom = top + height;
  ctx.save();
  ctx.font = font(11, 600);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  function label(text, left, cy, color) {
    const w = ctx.measureText(text).width + 8;
    ctx.fillStyle = T.bg;
    ctx.fillRect(left, cy - 8, w, 16);
    ctx.fillStyle = color;
    ctx.fillText(text, left + 4, cy);
    return left + w;
  }
  ctx.save();
  ctx.beginPath(); ctx.rect(0, top, width, height); ctx.clip();
  for (const e of state.events) {
    if (!visible(e, options, state)) continue;
    let left = Math.max(0, x(e.t)), right = Math.min(width, x(e.t2 ?? e.t));
    let cy = y(e.k === 'order' ? e.vwapPt : e.pt);
    const endY = e.k === 'sweep' ? y(e.pt2) : cy;
    if (left > right || Math.min(cy, endY) > bottom || Math.max(cy, endY) < top) continue;
    let low = Math.min(cy, endY) - 7, high = Math.max(cy, endY) + 7;
    // Keep the newest trade's caption visible against the live right edge.
    function caption(text, at, ink, gap = 5) {
      const w = ctx.measureText(text).width + 8;
      if (right + gap + w <= width) right = label(text, right + gap, at, ink);
      else {
        left = Math.max(0, left - gap - w);
        right = Math.max(right, label(text, left, at, ink));
      }
    }
    const color = e.side === 1 ? T.line5 : T.line6;
    const estimate = e.estimate || e.status === 'possible' || state.mode === 'estimate';
    ctx.fillStyle = ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    if (e.k === 'absorption') {
      const half = Math.max(5, Math.abs(y(e.pt + .5) - cy));
      low = cy - half; high = cy + half;
      ctx.globalAlpha = .18;
      ctx.fillRect(left, low, right - left, 2 * half);
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1;
      ctx.strokeRect(left, low, right - left, 2 * half);
      right = label('Absorption · estimate', left, cy, color);
      right = Math.max(right, x(e.t2));
    } else if (e.k === 'iceberg') {
      const confirmed = e.status === 'confirmed';
      const ink = confirmed ? color : e.status === 'likely' ? T.line2 : T.line4;
      ctx.strokeStyle = ctx.fillStyle = ink;
      if (options.icebergs === 'dots') {
        left = right;
        ctx.beginPath(); ctx.arc(right, cy, 4, 0, Math.PI * 2);
        if (confirmed) ctx.fill(); else ctx.stroke();
      } else {
        right = Math.max(left + 12, right);
        ctx.setLineDash(confirmed ? [] : e.status === 'likely' ? [6, 3] : [2, 3]);
        ctx.beginPath(); ctx.moveTo(left, cy); ctx.lineTo(right, cy); ctx.stroke();
        ctx.setLineDash([]);
      }
      const notes = [];
      if (options.icebergs === 'count') notes.push('×' + e.refills);
      if (estimate) notes.push('estimate');
      if (notes.length) caption(notes.join(' '), cy, ink);
      if (options.badge) badges.push([price(e.pt), cy, ink]);
    } else if (e.k === 'sweep') {
      ctx.beginPath(); ctx.moveTo(left, cy); ctx.lineTo(right, endY); ctx.stroke();
      const d = Math.sign(cy - endY) || e.side;
      ctx.beginPath(); ctx.moveTo(right, endY); ctx.lineTo(right - 4, endY + d * 6);
      ctx.lineTo(right + 4, endY + d * 6); ctx.fill();
      caption(e.size + ' · ' + e.prices + ' prices' + (estimate ? ' · estimate' : ''), endY, color);
    } else {
      const r = Math.min(15, 5 + Math.sqrt(e.size) / 3);
      const cx = right;
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
      if (e.iceberg > 0) {
        ctx.fillStyle = T.line4;
        ctx.beginPath(); ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, r, -Math.PI / 2, Math.PI * (2 * e.iceberg / e.size - .5)); ctx.fill();
      }
      left = cx - r; low = cy - r; high = cy + r;
      right = cx + r;
      caption(e.ordinary + ' + ' + e.iceberg + ' ice', cy, color, 2);
    }
    hits.push({ left: left - 5, right: right + 5, low, high, event: estimate ? { ...e, estimate } : e });
  }
  ctx.restore();
  for (const [text, cy, ink] of badges) label(text, width + 1, cy, ink);
  ctx.restore();
  return hits;
}

export function drawTooltip(ctx, hits, mouse, width, height) {
  if (!mouse || mouse.x < 0 || mouse.x > width || mouse.y < 0 || mouse.y > height) return;
  const hit = hits.findLast(h => mouse.x >= h.left && mouse.x <= h.right &&
    mouse.y >= h.low && mouse.y <= h.high);
  if (!hit) return;
  const lines = describe(hit.event);
  ctx.save();
  ctx.font = font(12);
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  const w = Math.min(width, Math.max(...lines.map(s => ctx.measureText(s).width)) + 20);
  const h = lines.length * 18 + 12;
  const x = Math.max(0, Math.min(width - w, mouse.x + 12));
  const y = Math.max(0, mouse.y + h + 12 > height ? mouse.y - h - 12 : mouse.y + 12);
  ctx.fillStyle = T.tooltip; ctx.strokeStyle = T.border;
  ctx.fillRect(x, y, w, h); ctx.strokeRect(x, y, w, h);
  ctx.fillStyle = T.text;
  lines.forEach((line, i) => ctx.fillText(line, x + 10, y + 15 + i * 18, w - 20));
  ctx.restore();
}
