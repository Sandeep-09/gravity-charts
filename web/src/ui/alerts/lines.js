// Canvas 2D alert lines & axis tags using theme colours (T in chart/theme.js), plus a lightweight
// non-invasive overlay manager for charts until chart.js calls drawLines/drawAxisTags directly.
import { T, font } from '../../chart/theme.js';
import { roundRectFill, TAG_RADIUS } from '../../chart/canvas-ui.js';
import { evaluateDrawingAt } from '../../data/alerts/drawing-eval.js';
import { fmtPrice, tfLabel } from '../../util.js';

function colorForRole(role, active) {
  if (!active) return T.text2;
  if (role === 'up') return T.up;
  if (role === 'down') return T.down;
  if (role === 'accent') return T.accent;
  return T.warn;
}

function contrastInk(hexOrRgb) {
  let r = 200, g = 200, b = 200;
  const m = /^#([0-9a-f]{6})/i.exec(String(hexOrRgb || ''));
  if (m) {
    const n = parseInt(m[1], 16);
    r = n >> 16; g = (n >> 8) & 255; b = n & 255;
  } else {
    const k = String(hexOrRgb || '').match(/\d+(\.\d+)?/g);
    if (k && k.length >= 3) [r, g, b] = k.map(Number);
  }
  return (0.299 * r + 0.587 * g + 0.114 * b) > 145 ? '#121214' : '#ffffff';
}

function formatTag(pane, value, decimals, chart) {
  if (!pane || pane.kind === 'main') return fmtPrice(value, decimals);
  if (typeof chart.fmtAxis === 'function') return chart.fmtAxis(pane, value);
  return Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(2);
}

/**
 * Compute all drawable alert line specs for a given chart. Pure function (testable in Node).
 * Returns [{ id, paneId, value, label, tag, active, check, role, dashed }]
 */
export function alertLineSpecs(chart, items, { showLines = true, now = Date.now(), registry = {} } = {}) {
  if (!showLines || !chart || !Array.isArray(items) || !items.length) return [];
  const root = chart.s?.root;
  const tf = chart.s?.tf;
  const decimals = chart.decimals ?? 2;
  const panes = chart.panes || [];
  const mainPane = panes[0] || { id: 'main', kind: 'main' };
  const bars = chart.bars || [];
  const evalT = chart.sym?.lastTs || bars[bars.length - 1]?.t || now;
  const out = [];

  for (const a of items) {
    if (!a || a.root !== root || a.showLine === false) continue;
    if (a.status !== 'on' && a.status !== 'paused') continue;
    if (a.expiresAt != null && now >= a.expiresAt) continue;

    const active = a.status === 'on';
    const suffix = [
      a.check === 'close' ? `${tfLabel(a.tf || 300)} close` : '',
      !active ? 'paused' : '',
    ].filter(Boolean).join(' · ');

    if (a.kind === 'price' || !a.kind) {
      if (!Number.isFinite(a.level)) continue;
      const role = a.op === 'above' ? 'up' : a.op === 'below' ? 'down' : 'warn';
      const head = a.sourceLabel || (a.op === 'above' ? 'Above' : a.op === 'below' ? 'Below' : 'Cross');
      out.push({
        id: a.id, paneId: mainPane.id, value: a.level, active, check: a.check || 'touch', role,
        label: suffix ? `${head} · ${suffix}` : head,
        tag: formatTag(mainPane, a.level, a.decimals ?? decimals, chart),
      });
      continue;
    }

    if (a.kind === 'pct') {
      if (a.tf && tf && a.tf !== tf) continue;
      if (bars.length <= a.bars) continue;
      const ref = bars[bars.length - 1 - a.bars]?.c;
      if (!Number.isFinite(ref) || ref <= 0) continue;
      if (a.op === 'above' || a.op === 'cross') {
        const v = +(ref * (1 + a.pct / 100)).toFixed(decimals);
        const head = `+${a.pct}% / ${a.bars}b`;
        out.push({
          id: a.id + ':up', paneId: mainPane.id, value: v, active, check: a.check || 'touch', role: 'up',
          label: suffix ? `${head} · ${suffix}` : head,
          tag: formatTag(mainPane, v, decimals, chart),
        });
      }
      if (a.op === 'below' || a.op === 'cross') {
        const v = +(ref * (1 - a.pct / 100)).toFixed(decimals);
        const head = `-${a.pct}% / ${a.bars}b`;
        out.push({
          id: a.id + ':dn', paneId: mainPane.id, value: v, active, check: a.check || 'touch', role: 'down',
          label: suffix ? `${head} · ${suffix}` : head,
          tag: formatTag(mainPane, v, decimals, chart),
        });
      }
      continue;
    }

    if (a.kind === 'drawing' && a.drawing) {
      const g = evaluateDrawingAt(a.drawing, evalT);
      if (!g) continue;
      const name = a.drawing.name || a.drawing.type || 'Drawing';
      if (g.kind === 'line' && Number.isFinite(g.price)) {
        const role = a.op === 'above' ? 'up' : a.op === 'below' ? 'down' : 'accent';
        out.push({
          id: a.id, paneId: mainPane.id, value: g.price, active, check: a.check || 'touch', role,
          label: suffix ? `${name} · ${suffix}` : name,
          tag: formatTag(mainPane, g.price, decimals, chart),
        });
      } else if (g.kind === 'zone') {
        if (a.op !== 'below' && Number.isFinite(g.hi)) {
          out.push({
            id: a.id + ':hi', paneId: mainPane.id, value: g.hi, active, check: a.check || 'touch', role: 'accent',
            label: `${name} top${suffix ? ' · ' + suffix : ''}`,
            tag: formatTag(mainPane, g.hi, decimals, chart),
          });
        }
        if (a.op !== 'above' && Number.isFinite(g.lo)) {
          out.push({
            id: a.id + ':lo', paneId: mainPane.id, value: g.lo, active, check: a.check || 'touch', role: 'accent',
            label: `${name} bottom${suffix ? ' · ' + suffix : ''}`,
            tag: formatTag(mainPane, g.lo, decimals, chart),
          });
        }
      }
      continue;
    }

    if (a.kind === 'indicator' && a.rhs?.source === 'value' && Number.isFinite(a.rhs.value) && a.lhs?.source === 'indicator') {
      const indId = a.lhs.indId;
      const targetPane = panes.find(p => p.kind === 'ind' && p.ind?.id === indId)
        || (registry[indId]?.position === 'overlay' ? mainPane : null);
      if (!targetPane) continue;
      const role = a.op === 'above' ? 'up' : a.op === 'below' ? 'down' : 'warn';
      const head = `${(registry[indId]?.title || indId.toUpperCase())} ${a.op === 'above' ? '↑' : a.op === 'below' ? '↓' : '↕'} ${a.rhs.value}`;
      out.push({
        id: a.id, paneId: targetPane.id, value: a.rhs.value, active, check: a.check || 'touch', role,
        label: suffix ? `${head} · ${suffix}` : head,
        tag: formatTag(targetPane, a.rhs.value, decimals, chart),
      });
    }
  }
  return out;
}

function drawBellGlyph(ctx, x, y, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.arc(x, y - 1, 3, Math.PI, 0);
  ctx.lineTo(x + 4, y + 2.5);
  ctx.lineTo(x - 4, y + 2.5);
  ctx.closePath();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x - 1.2, y + 4);
  ctx.lineTo(x + 1.2, y + 4);
  ctx.stroke();
  ctx.restore();
}

/**
 * Draw alert lines for one pane inside the plot area [0 .. chart.plotW].
 * Designed to be called either from Chart.drawMain (via Integration lines) or from AlertChartLines.
 */
export function drawAlertLines(chart, ctx, pane, specs) {
  if (!pane || !specs || !specs.length) return;
  const pw = chart.plotW;
  const matching = specs.filter(s => s.paneId === pane.id);
  if (!matching.length) return;

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, pane.top, pw, pane.h);
  ctx.clip();

  const placedY = []; // avoid overlapping label pills when two alerts sit near the same price
  for (const s of matching) {
    const rawY = chart.y(pane, s.value);
    if (!Number.isFinite(rawY) || rawY < pane.top - 12 || rawY > pane.top + pane.h + 12) continue;
    const y = Math.round(rawY) + 0.5;
    const col = colorForRole(s.role, s.active);

    ctx.save();
    ctx.globalAlpha = s.active ? 0.9 : 0.48;
    ctx.strokeStyle = col;
    ctx.lineWidth = s.active ? 1.2 : 1;
    ctx.setLineDash(s.active ? [5, 4] : [2, 3]);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(pw, y);
    ctx.stroke();
    ctx.setLineDash([]);

    // Compact badge pill on the right edge of the plot
    ctx.font = font(10.5, 600);
    const label = String(s.label || '');
    const tw = ctx.measureText(label).width;
    const pillW = Math.min(pw - 16, tw + 24);
    const pillH = 18;
    const px = Math.max(6, pw - pillW - 8);
    let py = Math.max(pane.top + 2, Math.min(pane.top + pane.h - pillH - 2, Math.round(rawY - pillH / 2)));
    for (let tries = 0; tries < 6 && placedY.some(prev => Math.abs(prev - py) < pillH + 2); tries++) {
      const next = py - (pillH + 2);
      py = next >= pane.top + 2 ? next : Math.min(pane.top + pane.h - pillH - 2, py + (pillH + 2));
    }
    placedY.push(py);

    ctx.globalAlpha = s.active ? 0.92 : 0.72;
    ctx.fillStyle = T.bg;
    roundRectFill(ctx, px, py, pillW, pillH, 4);
    ctx.strokeStyle = col;
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(px + 0.5, py + 0.5, pillW - 1, pillH - 1, 4);
    else ctx.rect(px + 0.5, py + 0.5, pillW - 1, pillH - 1);
    ctx.stroke();

    drawBellGlyph(ctx, px + 9.5, py + pillH / 2, col);
    ctx.fillStyle = s.active ? T.text : T.text2;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, px + 18, py + pillH / 2 + 0.5, Math.max(0, pillW - 22));
    ctx.restore();
  }
  ctx.restore();
}

/**
 * Draw right-axis tags for all visible alert lines across panes.
 */
export function drawAlertAxisTags(chart, ctx, specs) {
  if (!specs || !specs.length) return;
  const pw = chart.plotW;
  const panesById = new Map((chart.panes || []).map(p => [p.id, p]));

  ctx.save();
  for (const s of specs) {
    const pane = panesById.get(s.paneId);
    if (!pane) continue;
    const rawY = chart.y(pane, s.value);
    if (!Number.isFinite(rawY) || rawY < pane.top + 6 || rawY > pane.top + pane.h - 6) continue;
    const col = colorForRole(s.role, s.active);
    const y = Math.round(rawY - 9);

    ctx.globalAlpha = s.active ? 0.95 : 0.6;
    ctx.fillStyle = col;
    roundRectFill(ctx, pw + 3, y, 74, 18, TAG_RADIUS);
    ctx.fillStyle = contrastInk(col);
    ctx.font = font(10.5, 600);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(s.tag || ''), pw + 8, rawY + 0.5, 64);
  }
  ctx.restore();
}

/**
 * Non-invasive overlay canvas bridge that keeps alert lines rendered on every mounted Chart
 * without editing locked chart.js. Automatically yields if chart.js calls native drawLines().
 */
export class AlertChartLines {
  constructor({ app, book, registry }) {
    this.app = app;
    this.book = book;
    this.registry = registry;
    this.entries = new Map(); // Chart -> { canvas, ctx, sig, offs, ro }
    this.rev = 0;
    this.raf = 0;
    this.native = false;
    this.observer = null;
  }

  start() {
    this.offBook = this.book.on('change', () => { this.rev++; this.schedule(); });
    const host = typeof document !== 'undefined' ? document.getElementById('charts') : null;
    if (host && typeof MutationObserver === 'function') {
      this.observer = new MutationObserver(() => this.syncCharts());
      this.observer.observe(host, { childList: true });
    }
    if (typeof document !== 'undefined' && document.documentElement && typeof MutationObserver === 'function') {
      this.themeObserver = new MutationObserver(() => this.schedule());
      this.themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    }
    this.syncCharts();
  }

  markNative() {
    if (this.native) return;
    this.native = true;
    for (const ch of [...this.entries.keys()]) this.detach(ch);
  }

  syncCharts() {
    if (this.native) return;
    const charts = Array.isArray(this.app?.charts) ? this.app.charts : [];
    const alive = new Set(charts);
    for (const ch of [...this.entries.keys()]) if (!alive.has(ch)) this.detach(ch);
    for (const ch of charts) if (!this.entries.has(ch) && ch?.el && ch?.main) this.attach(ch);
    this.schedule();
  }

  attach(ch) {
    const canvas = document.createElement('canvas');
    canvas.className = 'c-alerts';
    canvas.setAttribute('aria-hidden', 'true');
    ch.main.after(canvas);
    const ctx = canvas.getContext('2d');
    const bump = () => this.schedule();
    const offs = [
      ch.on?.('live', bump),
      ch.on?.('data', bump),
      ch.on?.('settings', bump),
    ].filter(Boolean);
    const onMove = () => this.schedule();
    ch.over?.addEventListener('pointermove', onMove, { passive: true });
    ch.over?.addEventListener('pointerup', onMove, { passive: true });
    ch.over?.addEventListener('wheel', onMove, { passive: true });
    let ro = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(bump);
      ro.observe(ch.el);
    }
    this.entries.set(ch, { canvas, ctx, sig: '', offs, ro, onMove });
  }

  detach(ch) {
    const e = this.entries.get(ch);
    if (!e) return;
    for (const off of e.offs) off();
    ch.over?.removeEventListener('pointermove', e.onMove);
    ch.over?.removeEventListener('pointerup', e.onMove);
    ch.over?.removeEventListener('wheel', e.onMove);
    e.ro?.disconnect();
    e.canvas.remove();
    this.entries.delete(ch);
  }

  schedule() {
    if (this.native || this.raf || typeof requestAnimationFrame !== 'function') return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.paintAll();
    });
  }

  signature(ch) {
    const panes = (ch.panes || []).map(p => `${p.id}:${p.top}:${p.h}:${p.lo}:${p.hi}:${p.log ? 1 : 0}`).join('|');
    const last = ch.bars?.[ch.bars.length - 1];
    return `${this.rev}|${T.bg}|${T.warn}|${ch.W}|${ch.H}|${ch.dpr}|${ch.s?.root}|${ch.s?.tf}|${ch.ro}|${ch.spacing}|${ch.bars?.length}|${last?.t}|${panes}`;
  }

  paintAll() {
    if (this.native) return;
    const charts = Array.isArray(this.app?.charts) ? this.app.charts : [];
    if (charts.length !== this.entries.size || charts.some(c => !this.entries.has(c))) {
      const alive = new Set(charts);
      for (const ch of [...this.entries.keys()]) if (!alive.has(ch)) this.detach(ch);
      for (const ch of charts) if (!this.entries.has(ch) && ch?.el && ch?.main) this.attach(ch);
    }
    const items = this.book.data.items;
    const showLines = this.book.data.showLines !== false;
    const reg = typeof this.registry === 'function' ? this.registry() : (this.registry || {});
    const now = this.book.now();

    for (const [ch, e] of this.entries) {
      if (!ch.W || !ch.H || !ch.panes?.length) continue;
      const sig = this.signature(ch);
      if (sig === e.sig) continue;
      e.sig = sig;
      const dpr = ch.dpr || 1;
      const w = Math.round(ch.W * dpr), h = Math.round(ch.H * dpr);
      if (e.canvas.width !== w || e.canvas.height !== h) {
        e.canvas.width = w; e.canvas.height = h;
        e.canvas.style.width = ch.W + 'px'; e.canvas.style.height = ch.H + 'px';
      }
      e.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      e.ctx.clearRect(0, 0, ch.W, ch.H);
      if (!showLines) continue;
      const specs = alertLineSpecs(ch, items, { showLines, now, registry: reg });
      if (!specs.length) continue;
      for (const pane of ch.panes) drawAlertLines(ch, e.ctx, pane, specs);
      drawAlertAxisTags(ch, e.ctx, specs);
    }
  }

  destroy() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.offBook?.();
    this.observer?.disconnect();
    this.themeObserver?.disconnect();
    for (const ch of [...this.entries.keys()]) this.detach(ch);
  }
}
