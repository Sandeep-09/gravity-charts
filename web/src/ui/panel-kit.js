// Shared shell for the side panels added after the first set: header, sub bar, body, clean-up and small helpers.
import { icon } from '../icons.js';
import { hub } from '../data/hub.js';
import { T } from '../chart/theme.js';
import { escapeHTML } from '../util.js';

export class SidePanel {
  constructor(dock, id, title) {
    this.dock = dock; this.app = dock.app; this.id = id; this.offs = []; this.timers = [];
    this.el = document.createElement('section'); this.el.className = 'panel side-panel panel-' + id; this.el.setAttribute('aria-label', title);
    this.el.innerHTML = `<div class="panel-head"><span class="panel-title">${escapeHTML(title)}</span><span class="sp"></span>
      <button data-act="split" data-tip="Add a panel below" aria-label="Add a panel below">${icon('rows-3', 14, 1.6)}</button>
      <button data-act="close" data-tip="Close panel" aria-label="Close panel">${icon('x', 14, 1.8)}</button></div>`;
    this.el.querySelector('[data-act=close]').onclick = () => this.app.togglePanel(id, false);
    this.el.querySelector('[data-act=split]').onclick = e => this.app.openPanelsMenu(e.currentTarget);
    this.body = document.createElement('div'); this.body.className = 'panel-body sp-body'; this.el.append(this.body);
  }
  headButton(ic, label, onClick) {
    const b = document.createElement('button'); b.dataset.tip = label; b.setAttribute('aria-label', label); b.innerHTML = icon(ic, 14, 1.7); b.onclick = onClick;
    this.el.querySelector('.panel-head .sp').after(b); return b;
  }
  schedule() { if (!this.raf && !this.destroyed) this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); }); }
  unbind() { for (const f of this.offs) f(); this.offs = []; }
  setRoot(root) { this.unbind(); this.root = root; this.sym = this.app.replay?.symFor?.(root) || hub.sym(root); this.bind(); this.schedule(); }
  bind() {}
  render() {}
  destroy() { this.destroyed = true; this.unbind(); for (const t of this.timers) clearInterval(t); cancelAnimationFrame(this.raf); this.box?.destroy(); this.el.remove(); }
}

/** A canvas that fills its host. `paint(ctx, width, height)` is called again on resize. */
export class PanelCanvas {
  constructor(host, paint, label) {
    this.host = host; this.draw = paint; this.c = document.createElement('canvas'); this.c.setAttribute('role', 'img'); this.c.setAttribute('aria-label', label);
    host.append(this.c); this.ctx = this.c.getContext('2d'); this.ro = new ResizeObserver(() => this.paint()); this.ro.observe(host);
  }
  paint() {
    const w = this.host.clientWidth, h = this.host.clientHeight, d = window.devicePixelRatio || 1; if (!w || !h) return;
    if (this.c.width !== Math.round(w * d) || this.c.height !== Math.round(h * d)) { this.c.width = Math.round(w * d); this.c.height = Math.round(h * d); this.c.style.width = w + 'px'; this.c.style.height = h + 'px'; }
    this.ctx.setTransform(d, 0, 0, d, 0, 0); this.ctx.fillStyle = T.bg; this.ctx.fillRect(0, 0, w, h); this.draw(this.ctx, w, h);
  }
  destroy() { this.ro.disconnect(); this.c.remove(); }
}

/** Writes only when the text changed, so focus, selection and scrolling survive a refresh. */
export function setHTML(node, html) { if (node._html !== html) { node._html = html; node.innerHTML = html; } }
export const emptyState = (title, text = '') => `<div class="sp-empty"><strong>${escapeHTML(title)}</strong>${text ? `<span>${escapeHTML(text)}</span>` : ''}</div>`;
export const symbolChip = sym => `<span class="sym-chip"><i>${escapeHTML(String(sym.root).replace(/^EQ:/, '').slice(0, 5))}</i>${escapeHTML(sym.meta.symbol || sym.root)}</span>`;
export function download(name, text, type = 'application/json') {
  const a = document.createElement('a'), url = URL.createObjectURL(new Blob([text], { type })); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 2000);
}
/** Ask for one file and read it as text; null when the choice is cancelled or the file is too large. */
export function pickFile(accept, maxBytes = 5e6) {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input'); input.type = 'file'; input.accept = accept; input.oncancel = () => resolve(null);
    input.onchange = () => { const f = input.files[0]; if (!f) resolve(null); else if (f.size > maxBytes) reject(new Error('The file is too large')); else f.text().then(resolve, reject); };
    input.click();
  });
}
