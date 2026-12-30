// The side dock with columns, drag lines and registered panels. The panels of ui/panels.js run in it unchanged.
import { Dock, PANEL_DEFS } from '../panels.js';
import { icon } from '../../icons.js';
import { openPopover, item, sep } from '../popover.js';
import { store, escapeHTML } from '../../util.js';
import { registerPanel, panelEntry, isPanel, arrange, movePanel, canMove, resizePair } from './panel-registry.js';

for (const [id, d] of Object.entries(PANEL_DEFS)) if (!panelEntry(id)) registerPanel({ id, title: d.title, icon: d.ic, builtin: true });

const MIN_W = 220, MIN_H = 110;

export class PanelDock extends Dock {
  constructor(app, el) {
    super(app, el);
    this.cols = document.createElement('div'); this.cols.className = 'dock-cols'; el.append(this.cols);
    this.place = { cols: [], widths: [], heights: {} };
    this.roots = new WeakMap(); // the symbol each panel shows
  }
  // Panels this build can show. Other names stay in the saved state for a build that knows them.
  known(ids) { return ids.filter(isPanel); }
  sync(ids, root) {
    ids = this.known(ids);
    for (const [id, p] of [...this.panels]) if (!ids.includes(id)) { this.panels.delete(id); this.quiet(id, () => p.destroy()); p.el.remove(); }
    for (const id of ids) {
      if (!this.panels.has(id)) this.panels.set(id, this.make(id, root));
      const p = this.panels.get(id);
      if ((this.roots.get(p) ?? p.root) !== root) { this.roots.set(p, root); this.quiet(id, () => p.setRoot(root)); }
    }
    const before = this.place.cols.length;
    this.place = arrange(ids, this.app.state.panelGrid);
    if (before && this.place.cols.length && before !== this.place.cols.length) this.setWidth(this.width * this.place.cols.length / before);
    this.render();
    this.el.classList.toggle('hidden', !ids.length);
  }
  quiet(id, fn) { try { return fn(); } catch (e) { console.error('Panel ' + id, e); return null; } }
  make(id, root) {
    const def = panelEntry(id);
    try {
      if (!def?.create) return this.builtin(id, root);
      const made = def.create(this);
      return typeof made?.then === 'function' ? this.later(id, def, made) : usable(made);
    } catch (e) { console.error('Panel ' + id, e); return this.note(id, 'This panel could not be opened.'); }
  }
  // Dock.sync builds its own panels only into itself, so give it an empty dock for a moment and take the panel out.
  builtin(id, root) {
    const { el, panels } = this;
    this.el = document.createElement('div'); this.panels = new Map();
    try { super.sync([id], root); const p = this.panels.get(id); if (!p) throw new Error('not in this build'); return p; }
    finally { this.el = el; this.panels = panels; }
  }
  later(id, def, promise) {
    const wait = this.note(id, 'Loading…');
    promise.then(usable).then(p => {
      if (this.panels.get(id) !== wait) { this.quiet(id, () => p.destroy()); return; } // closed while loading
      this.panels.set(id, p); wait.el.replaceWith(p.el);
      this.roots.set(p, wait.root); this.quiet(id, () => p.setRoot(wait.root));
      this.fit();
    }).catch(e => { console.error('Panel ' + id, e); if (this.panels.get(id) === wait) wait.say('This panel could not be loaded.'); });
    return wait;
  }
  // stands in for a panel that is loading or failed; it can still be moved and closed
  note(id, text) {
    const el = document.createElement('section'), title = panelEntry(id)?.title || id;
    el.className = 'panel panel-note'; el.setAttribute('aria-label', title);
    el.innerHTML = `<div class="panel-head"><span class="panel-title">${escapeHTML(title)}</span><span class="sp"></span><button data-act="close" aria-label="Close panel">${icon('x', 14, 1.8)}</button></div><div class="empty" role="status"></div>`;
    el.querySelector('[data-act=close]').onclick = () => this.app.togglePanel(id, false);
    const say = t => { el.querySelector('.empty').textContent = t; }; say(text);
    return usable({ el, say, setRoot(root) { this.root = root; }, destroy() { el.remove(); } });
  }

  // ---------------------------------------------------------------- columns
  render() {
    const key = JSON.stringify(this.place.cols);
    if (key !== this.shown) { // moving an element resets its scroll position, so only when the places changed
      this.shown = key; this.cols.replaceChildren();
      this.place.cols.forEach((ids, c) => {
        if (c) this.cols.append(this.line('x', c));
        const col = document.createElement('div'); col.className = 'dock-col'; this.cols.append(col);
        ids.forEach((id, r) => { if (r) col.append(this.line('y', c, r)); col.append(this.panels.get(id).el); });
      });
    }
    this.fit();
  }
  fit() {
    [...this.cols.querySelectorAll('.dock-col')].forEach((col, c) => {
      col.style.flexGrow = this.place.widths[c];
      for (const id of this.place.cols[c]) { const p = this.panels.get(id); p.el.style.flexGrow = this.place.heights[id]; this.moveButton(id, p); }
    });
  }
  moveButton(id, p) {
    const head = p.el.querySelector('.panel-head'); if (!head || head.querySelector('[data-dock-move]')) return;
    const b = document.createElement('button'); b.dataset.dockMove = ''; b.dataset.tip = 'Move panel'; b.setAttribute('aria-label', 'Move panel'); b.innerHTML = icon('grip-vertical', 14, 1.6);
    b.onclick = e => { e.stopPropagation(); this.moveMenu(id, b); };
    head.lastElementChild ? head.lastElementChild.before(b) : head.append(b);
  }
  moveMenu(id, anchor) {
    openPopover(anchor, (el, close) => {
      for (const [dir, label] of [['left', 'Move left'], ['right', 'Move right'], ['up', 'Move up'], ['down', 'Move down']]) {
        item(el, { label, disabled: !canMove(this.place, id, dir), onClick: () => { close(); this.move(id, dir); } });
      }
      sep(el);
      item(el, { label: 'Make all sizes equal', onClick: () => { close(); this.place.widths = this.place.widths.map(() => 1); this.place.heights = {}; this.keep(); } });
    }, { align: 'right' });
  }
  move(id, dir) {
    const before = this.place.cols.length;
    this.place = movePanel(this.place, id, dir);
    if (before !== this.place.cols.length) this.setWidth(this.width * this.place.cols.length / before);
    this.keep(); this.app.resizeAll();
  }
  keep() { this.app.state.panelGrid = structuredClone(this.place); this.app.save(); this.place = arrange(this.place.cols.flat(), this.place); this.render(); }
  setWidth(w) { this.width = Math.round(Math.max(300, Math.min(window.innerWidth * 0.5, w))); this.el.style.width = this.width + 'px'; store.set('dockWidth', this.width); }

  line(axis, c, r) {
    const d = document.createElement('div'); d.className = 'dock-line ' + axis; d.tabIndex = 0;
    d.setAttribute('role', 'separator'); d.setAttribute('aria-orientation', axis === 'x' ? 'vertical' : 'horizontal'); d.setAttribute('aria-label', 'Resize panels');
    const start = () => {
      const px = el => el.getBoundingClientRect()[axis === 'x' ? 'width' : 'height'], a = px(d.previousElementSibling), b = px(d.nextElementSibling);
      const ids = axis === 'y' && [this.place.cols[c][r - 1], this.place.cols[c][r]];
      const [sa, sb] = ids ? ids.map(id => this.place.heights[id]) : [this.place.widths[c - 1], this.place.widths[c]];
      return delta => {
        const [na, nb] = resizePair(a, b, sa, sb, delta, axis === 'x' ? MIN_W : MIN_H);
        if (ids) { this.place.heights[ids[0]] = na; this.place.heights[ids[1]] = nb; } else { this.place.widths[c - 1] = na; this.place.widths[c] = nb; }
        this.fit();
      };
    };
    d.addEventListener('pointerdown', e => {
      e.preventDefault(); d.setPointerCapture(e.pointerId);
      const from = axis === 'x' ? e.clientX : e.clientY, apply = start(), move = ev => apply((axis === 'x' ? ev.clientX : ev.clientY) - from);
      const up = () => { d.removeEventListener('pointermove', move); this.keep(); };
      d.addEventListener('pointermove', move); d.addEventListener('lostpointercapture', up, { once: true });
    });
    d.addEventListener('keydown', e => {
      const step = (axis === 'x' ? { ArrowLeft: -20, ArrowRight: 20 } : { ArrowUp: -20, ArrowDown: 20 })[e.key]; if (!step) return;
      e.preventDefault(); e.stopPropagation(); start()(step); this.keep();
    });
    return d;
  }
}

function usable(p) {
  if (!(p?.el instanceof Element) || typeof p.setRoot !== 'function' || typeof p.destroy !== 'function') throw new TypeError('A panel needs el, setRoot(root) and destroy()');
  p.render ||= () => {}; p.schedule ||= () => p.render();
  return p;
}
