// The floating quick bar shown next to a selected drawing. It edits the most used style fields
// in place; everything else is in the settings dialog behind the gear button.
import { icon } from '../../icons.js';
import { openPopover, item, sec, sep } from '../../ui/popover.js';
import { clamp } from '../../util.js';
import { T } from '../theme.js';
import { toHex, withAlpha } from './color.js';
import { buildItemMenu } from './item-menu.js';

export class QuickBar {
  constructor(manager) {
    this.m = manager;
    this.el = null;
    this.forItem = null;
    this.visible = false;
  }
  ensure() {
    if (this.el) return this.el;
    const el = this.el = document.createElement('div');
    el.className = 'draw-toolbar quickbar hidden';
    el.setAttribute('role', 'toolbar');
    el.setAttribute('aria-label', 'Drawing');
    el.innerHTML = `<button class="grip" data-a="grip" aria-label="Move toolbar" data-tip="Move toolbar">${icon('grip-vertical', 15, 1.9)}</button>
      <label class="sw-wrap" data-tip="Line colour" aria-label="Line colour"><span class="sw"></span><input type="color" data-a="color"></label>
      <button data-a="width" data-tip="Line width" aria-label="Line width"><span class="lbl num">1.5</span></button>
      <button data-a="style" data-tip="Line style" aria-label="Line style">${icon('minus', 16, 2.2)}</button>
      <label class="sw-wrap fill" data-tip="Fill colour and opacity" aria-label="Fill colour and opacity"><span class="sw"></span><input type="color" data-a="fill"></label>
      <button data-a="text" data-tip="Text" aria-label="Text">${icon('type', 16, 1.9)}</button>
      <button data-a="lock" data-tip="Lock this drawing" aria-label="Lock drawing"></button>
      <button data-a="settings" data-tip="Drawing settings" aria-label="Drawing settings">${icon('settings-2', 16, 1.9)}</button>
      <button data-a="more" data-tip="Copy, order, sharing and folder" aria-label="More drawing options">${icon('ellipsis', 16, 1.9)}</button>
      <button data-a="del" data-tip="Delete" aria-label="Delete drawing">${icon('trash-2', 16, 1.9)}</button>`;
    el.addEventListener('pointerdown', e => e.stopPropagation());
    this.chart.el.append(el);
    const q = a => el.querySelector(`[data-a="${a}"]`);
    q('color').addEventListener('input', e => { const it = this.m.sel; if (it) { it.color = e.target.value; el.querySelector('.sw').style.background = e.target.value; this.m.ch.invalidate(); } });
    q('color').addEventListener('change', () => this.m.save());
    q('fill').addEventListener('input', e => { const it = this.m.sel; if (it) { it.fill = e.target.value; it.fillAlpha = it.fillAlpha || 0.12; this.m.ch.invalidate(); } });
    q('fill').addEventListener('change', () => { this.m.save(); this.m.ch.invalidate(); });
    q('width').onclick = e => this.widthMenu(e.currentTarget);
    q('style').onclick = e => this.styleMenu(e.currentTarget);
    q('fill').addEventListener('contextmenu', e => { e.preventDefault(); this.fillMenu(e.currentTarget); });
    q('text').onclick = () => { const it = this.m.sel; if (!it) return; this.m.editText(it, false); };
    q('lock').onclick = () => { const it = this.m.sel; if (!it) return; it.locked = !it.locked; this.m.save(); this.m.ch.invalidate(); };
    q('settings').onclick = () => this.m.openSettings();
    q('more').onclick = e => { const it = this.m.sel; if (it) openPopover(e.currentTarget, (pop, close) => buildItemMenu(pop, close, this.m, it)); };
    q('del').onclick = () => this.m.deleteSelected();
    const grip = q('grip');
    grip.addEventListener('pointerdown', e => {
      e.preventDefault();
      const r = el.getBoundingClientRect(), host = this.chart.el.getBoundingClientRect();
      const x0 = e.clientX - r.left, y0 = e.clientY - r.top;
      const mv = ev => {
        this.m.tbPos = { x: ev.clientX - host.left - x0, y: ev.clientY - host.top - y0 };
        el.style.left = this.m.tbPos.x + 'px'; el.style.top = this.m.tbPos.y + 'px';
      };
      const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
      window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
    });
    return el;
  }
  get chart() { return this.m.ch; }
  widthMenu(btn) {
    openPopover(btn, (el, close) => {
      el.style.width = '150px'; sec(el, 'Line width');
      for (const w of [1, 1.5, 2, 3, 4, 6]) item(el, { label: String(w), sel: (this.m.sel?.width || 1.5) === w, check: (this.m.sel?.width || 1.5) === w, onClick: () => { if (this.m.sel) { this.m.sel.width = w; this.m.save(); this.m.ch.invalidate(); } close(); } });
    });
  }
  styleMenu(btn) {
    openPopover(btn, (el, close) => {
      el.style.width = '160px'; sec(el, 'Line style');
      for (const [id, label] of [['solid', 'Solid'], ['dash', 'Dashed'], ['dot', 'Dotted'], ['longdash', 'Long dash']]) item(el, { label, sel: (this.m.sel?.style || 'solid') === id, check: (this.m.sel?.style || 'solid') === id, onClick: () => { if (this.m.sel) { this.m.sel.style = id; this.m.save(); this.m.ch.invalidate(); } close(); } });
    });
  }
  fillMenu(btn) {
    const it = this.m.sel; if (!it) return;
    openPopover(btn, (el, close) => {
      el.style.width = '200px'; sec(el, 'Fill');
      const row = document.createElement('div'); row.className = 'qb-fillrow';
      row.innerHTML = `<input type="color" value="${toHex(it.fill || it.color || '#d97757')}" aria-label="Fill colour">
        <label>Opacity <input type="range" min="0" max="100" step="1" value="${Math.round((it.fillAlpha ?? 0.12) * 100)}" aria-label="Fill opacity"><span class="num">${Math.round((it.fillAlpha ?? 0.12) * 100)}%</span></label>`;
      el.append(row);
      const col = row.querySelector('input[type=color]'), range = row.querySelector('input[type=range]'), out = row.querySelector('.num');
      col.oninput = () => { it.fill = col.value; it.fillAlpha = +range.value / 100; this.m.ch.invalidate(); };
      col.onchange = () => this.m.save();
      range.oninput = () => { it.fillAlpha = +range.value / 100; out.textContent = range.value + '%'; this.m.ch.invalidate(); };
      range.onchange = () => this.m.save();
      sep(el);
      item(el, { label: 'No fill', onClick: () => { it.fill = null; it.fillAlpha = 0; this.m.save(); this.m.ch.invalidate(); close(); } });
    });
  }
  hide() { if (this.el) this.el.classList.add('hidden'); this.visible = false; this.forItem = null; this.key = ''; }
  update() {
    const m = this.m, it = m.sel;
    if (!it || m.creating || m.app.hideDrawings || !m.items.includes(it)) { this.hide(); return; }
    const el = this.ensure();
    if (el.classList.contains('hidden')) el.classList.remove('hidden');
    this.visible = true;
    if (this.forItem !== it) this.key = '';
    const sig = [it.color, it.fill, it.fillAlpha, it.width, it.locked, !!it.text, it.textSize].join('|');
    if (this.forItem !== it || this.sig !== sig) {
      this.forItem = it; this.sig = sig;
      el.querySelector('.sw').style.background = it.color || T.drawing;
      el.querySelector('[data-a=color]').value = toHex(it.color || T.drawing);
      el.querySelector('.fill .sw').style.background = it.fill ? withAlpha(it.fill, Math.min(1, (it.fillAlpha ?? 0.12) * 3)) : 'transparent';
      el.querySelector('[data-a=fill]').value = toHex(it.fill || it.color || T.drawing);
      el.querySelector('[data-a=width] .lbl').textContent = String(it.width ?? 1.5);
      el.querySelector('[data-a=lock]').innerHTML = icon(it.locked ? 'lock' : 'lock-open', 16, 1.9);
      el.querySelector('[data-a=text]').classList.toggle('on', !!it.text);
    }
    if (m.tbPos && this.forItem === it) {
      const k = 'm' + m.tbPos.x + ',' + m.tbPos.y;
      if (k !== this.key) { this.key = k; el.style.left = m.tbPos.x + 'px'; el.style.top = m.tbPos.y + 'px'; }
      return;
    }
    if (!this.size) this.size = { w: el.offsetWidth || 246, h: el.offsetHeight || 40 };
    const P = it.pts.map(p => m.xy(p));
    const x = Math.min(...P.map(q => q[0])), y = Math.min(...P.map(q => q[1]));
    const left = Math.round(clamp(x - 8, 6, Math.max(6, m.ch.plotW - this.size.w - 8)));
    const top = Math.round(clamp(y - this.size.h - 16, 6, Math.max(6, m.ch.plotH - this.size.h - 6)));
    const k = left + ',' + top;
    if (k !== this.key) { this.key = k; el.style.left = left + 'px'; el.style.top = top + 'px'; }
  }
}
