import { T, font } from './theme.js';
import { metric, shade } from './footprint-analysis.js';
import { formatFootprintVolume as fmt } from './footprint-grid.js';

const sign = v => v > 0 ? '+' : '';
const label = (name, v) => (name.startsWith('Delta') ? sign(v) : '') + fmt(v) + (name === 'Delta %' && isFinite(v) ? '%' : '');
const tint = (rgb, a) => `rgba(${rgb.join(',')},${a})`;

export function paintMetrics(ctx, opt, k, tick, decimals, s, b, cell, x, y, w, h, max, fs) {
  const ladder = opt.style === 'Ladder', cluster = opt.style === 'Cluster';
  const preset = opt.style === 'Columns' && opt.columnPreset !== 'Display';
  const names = preset ? opt.columnPreset.split(' / ') : opt.mode === 'Bid x Ask' ? ['Bid','Ask'] : [opt.mode];
  if (ladder) names.splice(names.length === 2 ? 1 : 0, 0, 'Price');
  if (opt.secondMetric !== 'None' && !names.includes(opt.secondMetric)) names.push(opt.secondMetric);
  const width = w / names.length;
  ctx.textAlign = 'center';
  if (cluster && max) {
    const r = shade((s + b) / (max * 2), opt.steps);
    ctx.fillStyle = tint(b >= s ? T.fpBuy : T.fpSell, .12 + .46 * r);
    const span = Math.max(2, (w - 2) * Math.sqrt(r));
    ctx.fillRect(x + (w - span) / 2, y + 1, span, h - 2);
  }
  names.forEach((name, j) => {
    const value = metric(name, s, b), left = x + width * j;
    const price = name === 'Price', buy = name === 'Ask' || (name !== 'Bid' && b >= s);
    const imb = name === 'Ask' ? cell.buy : name === 'Bid' && cell.sell;
    if (price) {
      ctx.fillStyle = T.border;
      ctx.fillRect(left, y, width, h);
    } else if (!cluster && max && value) {
      const r = shade(Math.abs(value) / (name === 'Delta %' ? 100 : name === 'Volume' ? 2 * max : max), opt.steps);
      ctx.fillStyle = tint(buy ? T.fpBuy : T.fpSell, .08 + .42 * r);
      const span = ladder ? width * r : width - 1;
      ctx.fillRect(left + (ladder && !buy ? width - span : 0), y, span, h - 1);
    }
    ctx.font = font(fs, imb || price ? 700 : 500);
    ctx.fillStyle = price ? T.text2 : T.text;
    ctx.fillText(price ? (k * tick).toFixed(decimals) : label(name, value), left + width / 2, y + h / 2, width - 2);
  });
}

export function markCell(ctx, c, opt, x, y, w, h) {
  if (c.highlight) {
    ctx.fillStyle = T.line2;
    ctx.fillRect(x, y, w, 2);
  }
  if ((c.high && opt.highBox) || (c.low && opt.lowBox) || c.stacked) {
    ctx.strokeStyle = c.stacked ? (c.buy ? T.line3 : T.line6) : T.line1;
    ctx.lineWidth = c.stacked ? 2 : 1;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
  }
  if (c.auction && opt.unfinished) {
    ctx.fillStyle = T.line2;
    ctx.fillRect(x, y + h / 2 - 2, 6, 4);
  }
  if (c.found) {
    ctx.fillStyle = T.line4;
    ctx.fillRect(x + w - 11, y + h - 3, 11, 3);
  }
}

export function paintLevels(ch, ctx, p, levels) {
  for (const { k, i, kind } of levels.values()) {
    const y = Math.round(ch.py(k * ch.tick));
    if (y < p.top || y > p.top + p.h) continue;
    const x = Math.max(0, ch.xAt(i) + ch.spacing / 2 - 2);
    ctx.fillStyle = levelColor(kind);
    if (x < ch.plotW) ctx.fillRect(x, y, ch.plotW - x, 1);
  }
}
const levelColor = kind => ({ Ask:T.line3, Bid:T.line6, Auction:T.line2, POC:T.fpPoc })[kind];

export function paintStats(ctx, fr, mid, y, w) {
  ctx.font = font(10, 500);
  ctx.textAlign = 'center';
  ctx.fillStyle = T.text2;
  for (const [i, name] of ['Bid', 'Ask', 'Delta %'].entries()) {
    const v = metric(name, fr.sell, fr.buy);
    ctx.fillText((i === 2 ? 'Δ' : name) + ' ' + label(name, v), mid, y + 10 + i * 13, w);
  }
}

// Painted on the chart's existing overlay so moving the mouse never rebuilds the bars.
export function drawFootprintOverlay(ch, ctx) {
  const state = ch._fpFrame;
  if (!state || !(ch.fpMode() || ch.fpCompact())) return;
  const { frames, opt, levels, g, note } = state;
  const p = ch.panes[0], m = ch.mouse;
  ctx.save();
  if (opt.levelTags) {
    const used = [];
    for (const { k, kind } of [...levels.values()].reverse()) {
      const y = ch.py(k * ch.tick);
      if (y < p.top + 9 || y > p.top + p.h - 9 || used.some(v => Math.abs(v - y) < 18)) continue;
      ch.priceTag(ctx, y, (k * ch.tick).toFixed(ch.decimals), T.bg, levelColor(kind));
      used.push(y);
    }
  }
  const lens = opt.lens && ch._fpShift;
  if (m && (lens || opt.inspector) && m.x >= 0 && m.x <= ch.plotW && m.y >= p.top && m.y <= p.top + p.h) {
    const i = Math.round(ch.idxAtX(m.x)), fr = frames.get(i);
    const k = Math.floor((ch.vAtY(p, m.y) / ch.tick + .5) / g) * g;
    if (fr?.cells.get(k)?.visible) {
      const [s, b] = fr.m.get(k);
      const lines = [`${(k * ch.tick).toFixed(ch.decimals)}${g > 1 ? ' – ' + ((k+g-1)*ch.tick).toFixed(ch.decimals) : ''}  ${note}`];
      if (lens) {
        for (let j = k + 2*g; j >= k - 2*g; j -= g) {
          if (!fr.cells.get(j)?.visible) continue;
          const [bid, ask] = fr.m.get(j);
          lines.push(`${j === k ? '› ' : ''}${(j*ch.tick).toFixed(ch.decimals)}   ${bid} × ${ask}`);
        }
      } else lines.push(`Bid ${s}    Ask ${b}`);
      lines.push(`Vol ${s+b}    Δ ${label('Delta', b-s)}`);
      const line = lens ? 24 : 17, w = Math.min(ch.plotW, lens ? 266 : 208), h = line * lines.length + 12;
      const x = Math.max(0, m.x + w + 14 > ch.plotW ? m.x - w - 14 : m.x + 14);
      const y = Math.max(p.top, Math.min(m.y - h / 2, p.top + p.h - h));
      ctx.fillStyle = T.bg; ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = T.text2; ctx.lineWidth = 1; ctx.strokeRect(x, y, w, h);
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      lines.forEach((text, n) => {
        ctx.font = font(lens ? 16 : 12, 600);
        ctx.fillStyle = text.startsWith('›') ? T.accent : T.text;
        ctx.fillText(text, x + 9, y + 6 + line * (n + .5), w - 18);
      });
    }
  }
  ctx.restore();
}

export function bindFootprintLens(ch) {
  const controller = new AbortController();
  const update = e => {
    if (e.type !== 'blur' && e.key !== 'Shift') return;
    const held = e.type === 'keydown';
    if (!!ch._fpShift === held) return;
    ch._fpShift = held;
    if (ch.mouse && ch._fpFrame?.opt.lens && (ch.fpMode() || ch.fpCompact())) ch.invalidateOverlay();
  };
  for (const type of ['keydown', 'keyup', 'blur']) window.addEventListener(type, update, { signal: controller.signal });
  return () => controller.abort();
}
