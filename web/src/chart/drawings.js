// Drawing tools: trend line, horizontal line, ray, rectangle, text, measure. Anchored in (time, price),
// persisted per symbol in localStorage. Magnet snaps to OHLC; lock prevents editing; hide hides them.
import { T, font } from './theme.js';
import { store, clamp, fmtPrice, fmtSigned } from '../util.js';
import { roundRect } from './chart.js';
import { icon } from '../icons.js';

const TWO_POINT = new Set(['trend', 'ray', 'rect', 'measure']);
let idSeq = Date.now();

export class Drawings {
  constructor(ch) {
    this.ch = ch;
    this.items = [];
    this.sel = null;     // selected item
    this.hover = null;   // {item, handle}
    this.creating = null; // item being created
    this.drag = null;
    this.measure = null;
  }
  get app() { return this.ch.app; }
  key() { return 'drawings.' + this.ch.s.root; }
  load() { this.items = store.get(this.key(), []); this.snapshot = JSON.stringify(this.items); this.sel = null; this.creating = null; this.measure = null; }
  save() {
    const items = this.items.filter(d => d.type !== 'measure');
    const now = JSON.stringify(items);
    if (now !== this.snapshot) { this.app.recordDrawing && this.app.recordDrawing(this.ch.s.root, this.snapshot, now); this.snapshot = now; }
    store.set(this.key(), items);
    this.app.emit('drawings', this.ch.s.root, this.ch);
  }
  // other charts on the same symbol share drawings
  reloadFromStore() { const sel = this.sel && this.sel.id; this.load(); this.sel = this.items.find(d => d.id === sel) || null; this.tbFor = null; this.ch.invalidate(); }

  // ------------------------------------------------ coordinates
  toPt(x, y, snap) {
    const ch = this.ch, p = ch.panes[0];
    let u = ch.idxAtX(x) + 0.5; // slot float index
    let price = ch.vAtY(p, y);
    if (snap && (this.app.magnet)) {
      const i = Math.round(u - 0.5);
      const b = ch.bars[i];
      if (b) {
        u = i + 0.5;
        let best = null, bd = 1e9;
        for (const v of [b.o, b.h, b.l, b.c]) { const d = Math.abs(ch.py(v) - y); if (d < bd) { bd = d; best = v; } }
        if (bd < 40) price = best;
      }
    }
    price = Math.round(price / ch.tick) * ch.tick;
    return { t: ch.timeAtIdx(u), p: +price.toFixed(8) };
  }
  xy(pt) { const ch = this.ch; return [ch.xAtTime(pt.t), ch.py(pt.p)]; }
  snapPrice(i, price, y) {
    const b = this.ch.bars[i]; if (!b) return null;
    let best = null, bd = 1e9;
    for (const v of [b.o, b.h, b.l, b.c]) { const d = Math.abs(this.ch.py(v) - y); if (d < bd) { bd = d; best = v; } }
    return bd < 30 ? best : null;
  }

  // ------------------------------------------------ interaction
  onDown(pos, e) {
    const tool = this.app.tool;
    const mp = this.ch.panes[0];
    if (pos.y > mp.top + mp.h) return false;
    if (this.measure && !this.creating) { this.measure = null; this.ch.invalidate(); if (tool === 'cursor') return true; }
    if (this.creating) { // click-click completion
      this.creating.pts[1] = this.toPt(pos.x, pos.y, true);
      this.finish();
      return true;
    }
    if (tool && tool !== 'cursor') {
      const pt = this.toPt(pos.x, pos.y, true);
      if (tool === 'hline') { this.add({ type: 'hline', pts: [pt] }); this.doneTool(); return true; }
      if (tool === 'text') { this.editText({ type: 'text', pts: [pt], text: '' }, true); this.doneTool(); return true; }
      if (TWO_POINT.has(tool)) {
        const d = { id: ++idSeq, type: tool, pts: [pt, { ...pt }], color: tool === 'measure' ? null : T.drawing };
        this.creating = d; this.downAt = pos;
        if (tool === 'measure') this.measure = d; else this.items.push(d);
        this.drag = { kind: 'create' };
        this.ch.invalidate();
        return true;
      }
    }
    if (this.app.hideDrawings) return false;
    const h = this.hit(pos);
    if (h) {
      this.sel = h.item;
      this.tbPos = null; this.tbFor = null;
      if (!this.app.lockDrawings && !h.item.locked) this.drag = { kind: h.handle != null ? 'handle' : 'move', handle: h.handle, start: this.toPt(pos.x, pos.y, false), orig: h.item.pts.map(p => ({ ...p })) };
      this.ch.invalidate();
      return true;
    }
    if (this.sel) { this.sel = null; this.ch.invalidate(); }
    return false;
  }
  onMove(pos) {
    const d = this.drag; if (!d) return;
    if (d.kind === 'create' && this.creating) { this.creating.pts[1] = this.toPt(pos.x, pos.y, true); }
    else if (d.kind === 'handle') { this.sel.pts[d.handle] = this.toPt(pos.x, pos.y, true); }
    else if (d.kind === 'move') {
      const cur = this.toPt(pos.x, pos.y, false);
      const dt = cur.t - d.start.t, dp = cur.p - d.start.p;
      this.sel.pts = d.orig.map(p => ({ t: p.t + dt, p: +(p.p + dp).toFixed(8) }));
    }
    this.ch.invalidate();
  }
  onUp(pos) {
    const d = this.drag; this.drag = null;
    if (!d) return;
    if (d.kind === 'create' && this.creating) {
      const moved = Math.hypot(pos.x - this.downAt.x, pos.y - this.downAt.y) > 4;
      if (moved) this.finish(); // drag-to-draw; otherwise wait for the second click
      return;
    }
    if (d.kind === 'handle' || d.kind === 'move') { this.tbFor = null; this.save(); }
  }
  onHover(pos) {
    if (this.creating) { this.creating.pts[1] = this.toPt(pos.x, pos.y, true); this.ch.invalidate(); return; }
    if (this.app.hideDrawings) { this.hover = null; return; }
    const h = this.hit(pos);
    const changed = (h && h.item) !== (this.hover && this.hover.item);
    this.hover = h;
    if (changed) this.ch.invalidate();
  }
  onDblClick(pos) {
    const h = this.hit(pos);
    if (h && h.item.type === 'text') this.editText(h.item, false);
  }
  cursor() { if (this.creating) return 'crosshair'; if (!this.hover) return null; return this.hover.handle != null ? 'pointer' : 'move'; }
  finish() {
    const d = this.creating; this.creating = null;
    if (d.type === 'measure') { this.measure = d; this.doneTool(); this.ch.invalidate(); return; }
    this.sel = d; this.save(); this.doneTool(); this.ch.invalidate();
  }
  cancel() {
    if (this.creating) { this.items = this.items.filter(d => d !== this.creating); this.creating = null; }
    this.measure = null; this.drag = null;
    this.ch.invalidate();
  }
  doneTool() { if (!this.app.stayInDrawMode) this.app.setTool('cursor'); }
  add(d) { d.id = ++idSeq; d.color = d.color || T.drawing; this.items.push(d); this.sel = d; this.save(); this.ch.invalidate(); }
  deleteSelected() { if (!this.sel) return false; this.items = this.items.filter(d => d !== this.sel); this.sel = null; this.save(); this.ch.invalidate(); return true; }
  clearAll() { this.items = []; this.sel = null; this.measure = null; this.save(); this.ch.invalidate(); }

  editText(item, isNew) {
    const [x, y] = this.xy(item.pts[0]);
    const inp = document.createElement('input');
    inp.className = 'draw-text-input'; inp.value = item.text || ''; inp.placeholder = 'Text';
    inp.style.left = Math.round(x) + 'px'; inp.style.top = Math.round(y - 14) + 'px';
    this.ch.el.append(inp); inp.focus(); inp.select();
    let done = false;
    const commit = ok => {
      if (done) return; done = true;
      const v = inp.value.trim(); inp.remove();
      if (!ok) return;
      if (isNew) { if (v) this.add({ ...item, text: v }); }
      else { if (v) item.text = v; else this.items = this.items.filter(d => d !== item); this.save(); this.ch.invalidate(); }
    };
    inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') commit(true); if (e.key === 'Escape') commit(false); });
    inp.addEventListener('blur', () => commit(true));
  }

  // ------------------------------------------------ hit testing
  hit(pos) {
    if (this.app.hideDrawings) return null;
    for (let k = this.items.length - 1; k >= 0; k--) {
      const d = this.items[k];
      const P = d.pts.map(p => this.xy(p));
      for (let h = 0; h < P.length; h++) if (d.type !== 'hline' && Math.hypot(pos.x - P[h][0], pos.y - P[h][1]) < 7) return { item: d, handle: h };
      if (d.type === 'hline') { if (Math.abs(pos.y - P[0][1]) < 5) return { item: d, handle: null }; continue; }
      if (d.type === 'trend' && segDist(pos, P[0], P[1]) < 5) return { item: d, handle: null };
      if (d.type === 'ray') { const e = rayEnd(P[0], P[1], this.ch.plotW, this.ch.plotH); if (segDist(pos, P[0], e) < 5) return { item: d, handle: null }; }
      if (d.type === 'rect') {
        const x0 = Math.min(P[0][0], P[1][0]), x1 = Math.max(P[0][0], P[1][0]), y0 = Math.min(P[0][1], P[1][1]), y1 = Math.max(P[0][1], P[1][1]);
        if (pos.x >= x0 - 4 && pos.x <= x1 + 4 && pos.y >= y0 - 4 && pos.y <= y1 + 4) return { item: d, handle: null };
      }
      if (d.type === 'text') {
        const ctx = this.ch.ctx; ctx.font = font(13, 500);
        const w = ctx.measureText(d.text || '').width;
        if (pos.x >= P[0][0] - 3 && pos.x <= P[0][0] + w + 3 && pos.y >= P[0][1] - 16 && pos.y <= P[0][1] + 4) return { item: d, handle: null };
      }
    }
    return null;
  }

  // ------------------------------------------------ rendering
  draw(ctx, p) {
    if (!this.app.hideDrawings) for (const d of this.items) this.drawItem(ctx, d, p);
    if (this.measure) this.drawMeasure(ctx, this.measure);
    if (this.creating && this.creating.type !== 'measure') this.drawLivePill(ctx, this.creating);
    this.updateToolbar();
  }
  // live measure label while drawing (spec §14): white pill next to the cursor
  drawLivePill(ctx, d) {
    const ch = this.ch;
    const [a, b] = d.pts;
    const bars = Math.round(ch.idxAtTime(b.t) - ch.idxAtTime(a.t));
    const dp = b.p - a.p, pct = a.p ? dp / a.p * 100 : 0;
    const txt = `${bars} × ${fmtSigned(dp, ch.decimals)} (${fmtSigned(pct, 2)}%)`;
    const [x, y] = this.xy(b);
    ctx.font = font(13, 600);
    const w = ctx.measureText(txt).width + 20;
    const bx = clamp(x + 14, 4, ch.plotW - w - 4), by = clamp(y + 12, 4, ch.plotH - 30);
    ctx.fillStyle = '#ffffff'; roundRect(ctx, bx, by, w, 24, 12); ctx.fill();
    ctx.fillStyle = '#000000'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(txt, bx + 10, by + 12.5);
  }
  // floating toolbar for the selected drawing: grip, colour, lock, delete
  updateToolbar() {
    const d = this.sel;
    if (!d || this.app.hideDrawings || this.creating || !this.items.includes(d)) { if (this.tb) this.tb.classList.add('hidden'); return; }
    if (!this.tb) {
      const tb = this.tb = document.createElement('div');
      tb.className = 'draw-toolbar hidden';
      tb.innerHTML = `<button class="grip" data-a="grip" aria-label="Move toolbar">${icon('grip-vertical', 16, 1.8)}</button>
        <label data-tip="Colour" aria-label="Colour"><span class="sw"></span><input type="color" data-a="color"></label>
        <button data-a="lock" data-tip="Lock this drawing" aria-label="Lock drawing"></button>
        <button data-a="del" data-tip="Delete" aria-label="Delete drawing">${icon('trash-2', 16, 1.8)}</button>`;
      tb.addEventListener('pointerdown', e => e.stopPropagation());
      tb.querySelector('[data-a=color]').addEventListener('input', e => { if (this.sel) { this.sel.color = e.target.value; this.ch.invalidate(); } });
      tb.querySelector('[data-a=color]').addEventListener('change', () => this.save());
      tb.querySelector('[data-a=lock]').onclick = () => { if (this.sel) { this.sel.locked = !this.sel.locked; this.save(); this.ch.invalidate(); } };
      tb.querySelector('[data-a=del]').onclick = () => this.deleteSelected();
      const grip = tb.querySelector('[data-a=grip]');
      grip.addEventListener('pointerdown', e => {
        e.preventDefault(); grip.setPointerCapture(e.pointerId);
        const r = tb.getBoundingClientRect(), x0 = e.clientX - r.left, y0 = e.clientY - r.top;
        const host = this.ch.el.getBoundingClientRect();
        const mv = ev => { this.tbPos = { x: ev.clientX - host.left - x0, y: ev.clientY - host.top - y0 }; tb.style.left = this.tbPos.x + 'px'; tb.style.top = this.tbPos.y + 'px'; };
        const up = () => { grip.removeEventListener('pointermove', mv); grip.removeEventListener('pointerup', up); };
        grip.addEventListener('pointermove', mv); grip.addEventListener('pointerup', up);
      });
      this.ch.el.append(tb);
    }
    const tb = this.tb;
    tb.classList.remove('hidden');
    tb.querySelector('.sw').style.background = d.color || T.drawing;
    tb.querySelector('[data-a=color]').value = /^#[0-9a-f]{6}$/i.test(d.color || '') ? d.color : '#5b9cf6';
    tb.querySelector('[data-a=lock]').innerHTML = icon(d.locked ? 'lock' : 'lock-open', 16, 1.8);
    if (this.tbPos && this.tbFor === d) return;
    this.tbFor = d; this.tbPos = null;
    const P = d.pts.map(pt => this.xy(pt));
    const x = Math.min(...P.map(q => q[0])), y = Math.min(...P.map(q => q[1]));
    tb.style.left = clamp(x, 8, this.ch.plotW - 190) + 'px';
    tb.style.top = clamp(y - 62, 8, this.ch.plotH - 54) + 'px';
  }
  drawItem(ctx, d, p) {
    const P = d.pts.map(pt => this.xy(pt));
    const sel = d === this.sel, hov = this.hover && this.hover.item === d;
    ctx.strokeStyle = d.color || T.drawing; ctx.fillStyle = d.color || T.drawing;
    ctx.lineWidth = sel || hov ? 2 : 1.5; ctx.setLineDash([]);
    ctx.beginPath();
    if (d.type === 'trend') { ctx.moveTo(P[0][0], P[0][1]); ctx.lineTo(P[1][0], P[1][1]); ctx.stroke(); }
    else if (d.type === 'ray') { const e = rayEnd(P[0], P[1], this.ch.plotW, this.ch.plotH); ctx.moveTo(P[0][0], P[0][1]); ctx.lineTo(e[0], e[1]); ctx.stroke(); }
    else if (d.type === 'hline') {
      const y = Math.round(P[0][1]) + 0.5; ctx.moveTo(0, y); ctx.lineTo(this.ch.plotW, y); ctx.stroke();
    } else if (d.type === 'rect') {
      const x0 = Math.min(P[0][0], P[1][0]), y0 = Math.min(P[0][1], P[1][1]);
      const w = Math.abs(P[1][0] - P[0][0]), h = Math.abs(P[1][1] - P[0][1]);
      ctx.globalAlpha = 0.12; ctx.fillRect(x0, y0, w, h); ctx.globalAlpha = 1;
      ctx.strokeRect(x0, y0, w, h);
    } else if (d.type === 'text') {
      ctx.font = font(13, 500); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      ctx.fillText(d.text || '', P[0][0], P[0][1]);
      if (sel) { const w = ctx.measureText(d.text || '').width; ctx.lineWidth = 1; ctx.setLineDash([3, 3]); ctx.strokeRect(P[0][0] - 3, P[0][1] - 15, w + 6, 20); ctx.setLineDash([]); }
    }
    if ((sel || hov) && d.type !== 'text' && d.type !== 'hline') {
      for (const q of P) { ctx.beginPath(); ctx.arc(q[0], q[1], 4.5, 0, Math.PI * 2); ctx.fillStyle = T.bg; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = d.color || T.drawing; ctx.stroke(); }
    }
    void p;
  }
  drawAxisLabels(ctx) {
    if (this.app.hideDrawings) return;
    const ch = this.ch;
    for (const d of this.items) {
      if (d.type !== 'hline' && d !== this.sel) continue;
      for (const pt of d.type === 'hline' ? [d.pts[0]] : d.pts) {
        const y = ch.py(pt.p);
        if (y < 0 || y > ch.panes[0].h) continue;
        ctx.fillStyle = d.color || T.drawing; roundRect(ctx, ch.plotW + 3, y - 9, 74, 18, 3); ctx.fill();
        ctx.fillStyle = '#0d0d0f'; ctx.font = font(12, 600); ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(fmtPrice(pt.p, ch.decimals), ch.plotW + 9, y);
      }
    }
  }
  drawMeasure(ctx, d) {
    const ch = this.ch;
    const [a, b] = d.pts.map(pt => this.xy(pt));
    const up = d.pts[1].p >= d.pts[0].p;
    const col = up ? 'rgba(204,124,94,' : 'rgba(150,170,220,';
    const x0 = Math.min(a[0], b[0]), y0 = Math.min(a[1], b[1]), w = Math.abs(b[0] - a[0]), h = Math.abs(b[1] - a[1]);
    ctx.fillStyle = col + '0.16)'; ctx.fillRect(x0, y0, w, h);
    ctx.strokeStyle = col + '0.9)'; ctx.lineWidth = 1;
    ctx.beginPath();
    const xm = (a[0] + b[0]) / 2, ym = (a[1] + b[1]) / 2;
    ctx.moveTo(xm, a[1]); ctx.lineTo(xm, b[1]); ctx.moveTo(a[0], ym); ctx.lineTo(b[0], ym); ctx.stroke();
    const dp = d.pts[1].p - d.pts[0].p;
    const ticks = Math.round(dp / ch.tick);
    const pct = d.pts[0].p ? dp / d.pts[0].p * 100 : 0;
    const bars = Math.round(ch.idxAtTime(d.pts[1].t) - ch.idxAtTime(d.pts[0].t));
    const ms = Math.abs(d.pts[1].t - d.pts[0].t);
    const pv = ch.meta && ch.meta.pointValue ? ' · $' + Math.round(Math.abs(dp) * ch.meta.pointValue).toLocaleString('en-US') : '';
    const l1 = `${fmtSigned(dp, ch.decimals)} (${fmtSigned(pct, 2)}%) · ${ticks} ticks`;
    const l2 = `${bars} bars · ${fmtDur(ms)}${pv}`;
    ctx.font = font(12, 600);
    const tw = Math.max(ctx.measureText(l1).width, ctx.measureText(l2).width) + 20;
    const bx = clamp(xm - tw / 2, 4, ch.plotW - tw - 4);
    const by = up ? y0 - 50 : y0 + h + 8;
    ctx.fillStyle = up ? '#8e4f39' : '#3d4a66'; roundRect(ctx, bx, clamp(by, 4, ch.plotH - 46), tw, 42, 6); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const yy = clamp(by, 4, ch.plotH - 46);
    ctx.fillText(l1, bx + tw / 2, yy + 13); ctx.font = font(11, 500); ctx.fillText(l2, bx + tw / 2, yy + 29);
  }
  drawPreview() { /* previews are drawn on the main canvas */ }
}

function segDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L = dx * dx + dy * dy;
  let t = L ? ((p.x - a[0]) * dx + (p.y - a[1]) * dy) / L : 0;
  t = clamp(t, 0, 1);
  return Math.hypot(p.x - (a[0] + t * dx), p.y - (a[1] + t * dy));
}
function rayEnd(a, b, W, H) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  if (!dx && !dy) return b;
  const k = (Math.max(W, H) * 4) / Math.hypot(dx, dy);
  return [a[0] + dx * k, a[1] + dy * k];
}
function fmtDur(ms) {
  const m = Math.round(ms / 60000);
  if (m < 60) return m + 'm';
  const h = Math.floor(m / 60);
  if (h < 48) return h + 'h ' + (m % 60) + 'm';
  return Math.floor(h / 24) + 'd ' + (h % 24) + 'h';
}
