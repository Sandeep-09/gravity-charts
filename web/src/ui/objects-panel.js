// Objects dock panel: a tree of the drawings and indicators on the active chart, with show/hide,
// lock, rename, delete and click-to-select/scroll.
import { icon } from '../icons.js';
import { escapeHTML } from '../util.js';

export class ObjectsPanel {
  constructor(dock) {
    this.dock = dock; this.app = dock.app; this.id = 'objects';
    this.el = document.createElement('section');
    this.el.className = 'panel panel-objects';
    this.el.setAttribute('aria-label', 'Objects');
    this.el.innerHTML = `<div class="panel-head"><span class="panel-title">Objects</span><span class="obj-count"></span><span class="sp"></span>
      <button data-act="split" data-tip="Add a panel below" aria-label="Add a panel below">${icon('rows-3', 14, 1.6)}</button>
      <button data-act="close" data-tip="Close panel" aria-label="Close panel">${icon('x', 14, 1.8)}</button></div>
      <div class="obj-body"></div>`;
    this.el.querySelector('[data-act=close]').onclick = () => this.app.togglePanel('objects', false);
    this.el.querySelector('[data-act=split]').onclick = e => this.app.openPanelsMenu(e.currentTarget);
    this.body = this.el.querySelector('.obj-body');
    this.body.addEventListener('click', e => this.onClick(e));
    this.body.addEventListener('dblclick', e => this.onDblClick(e));
    this.offs = [];
    this.raf = 0;
    this.bind();
    this.timer = setInterval(() => this.schedule(), 800);
  }
  get chart() { return this.app.active; }
  setRoot() { this.bind(); this.schedule(); }
  bind() {
    for (const f of this.offs) f();
    this.offs = [];
    if (!this.app.on) return;
    this.offs.push(this.app.on('drawings', ch => { if (!ch || ch === this.chart) this.schedule(); }));
    this.offs.push(this.app.on('active', () => this.schedule()));
  }
  schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); });
  }
  destroy() {
    clearInterval(this.timer);
    for (const f of this.offs) f();
    cancelAnimationFrame(this.raf);
    this.el.remove();
  }
  render() {
    const ch = this.chart;
    if (!ch) { this.body.innerHTML = '<div class="obj-empty">No chart</div>'; return; }
    const d = ch.drawings;
    const drawn = d.items;
    const inds = ch.inds.list;
    const total = drawn.length + inds.length;
    this.el.querySelector('.obj-count').textContent = total ? String(total) : '';
    const rows = drawn.map(item => {
      const hidden = item.hidden || (item.tfs && item.tfs.length && !item.tfs.includes(ch.s.tf));
      return `<div class="obj-row${item === d.sel ? ' sel' : ''}${hidden ? ' off' : ''}" data-kind="draw" data-id="${item.id}" role="button" tabindex="0">
        <button class="obj-btn" data-a="eye" data-tip="${hidden ? 'Show' : 'Hide'}" aria-label="${hidden ? 'Show' : 'Hide'}">${icon(hidden ? 'eye-off' : 'eye', 13, 1.8)}</button>
        <button class="obj-btn${item.locked ? ' on' : ''}" data-a="lock" data-tip="${item.locked ? 'Unlock' : 'Lock'}" aria-label="${item.locked ? 'Unlock' : 'Lock'}">${icon(item.locked ? 'lock' : 'lock-open', 13, 1.8)}</button>
        <span class="obj-ic">${icon(d.iconForType(item), 14, 1.7)}</span>
        <span class="obj-name" title="Double-click to rename">${escapeHTML(d.label(item))}</span>
        <button class="obj-btn del" data-a="del" data-tip="Delete" aria-label="Delete">${icon('x', 13, 2)}</button>
      </div>`;
    }).join('');
    const indRows = inds.map(ind => `<div class="obj-row${ind.visible ? '' : ' off'}" data-kind="ind" data-uid="${ind.uid}" role="button" tabindex="0">
        <button class="obj-btn" data-a="eye" data-tip="${ind.visible ? 'Hide' : 'Show'}" aria-label="${ind.visible ? 'Hide' : 'Show'}">${icon(ind.visible ? 'eye' : 'eye-off', 13, 1.8)}</button>
        <span class="obj-ic">${icon(ind.def.position === 'pane' ? 'activity' : 'chart-line', 14, 1.7)}</span>
        <span class="obj-name" title="${escapeHTML(ind.def.title || ind.id)}">${escapeHTML(ind.def.title || ind.id)}</span>
        <button class="obj-btn del" data-a="del" data-tip="Remove indicator" aria-label="Remove indicator">${icon('x', 13, 2)}</button>
      </div>`).join('');
    this.body.innerHTML = (total ? '' : `<div class="obj-empty"><span class="obj-empty-ic">${icon('layers', 30, 1.4)}</span><span>Nothing on this chart yet</span></div>`) +
      (drawn.length ? `<div class="obj-sec">Drawings<span>${drawn.length}</span></div><div class="obj-list">${rows}</div>` : '') +
      (inds.length ? `<div class="obj-sec">Indicators<span>${inds.length}</span></div><div class="obj-list">${indRows}</div>` : '');
    this.body.querySelectorAll('.obj-row').forEach(r => { r.onkeydown = e => { if (e.key === 'Enter') r.click(); }; });
  }
  onClick(e) {
    const ch = this.chart; if (!ch) return;
    const row = e.target.closest('.obj-row'); if (!row) return;
    const act = e.target.closest('[data-a]')?.dataset.a;
    if (row.dataset.kind === 'draw') {
      const item = ch.drawings.items.find(x => String(x.id) === row.dataset.id);
      if (!item) return;
      if (act === 'eye') { ch.drawings.toggleHidden(item); this.schedule(); return; }
      if (act === 'lock') { ch.drawings.toggleLocked(item); this.schedule(); return; }
      if (act === 'del') { ch.drawings.removeItem(item); this.schedule(); return; }
      ch.drawings.select(item);
      ch.drawings.scrollTo(item);
      this.schedule();
    } else {
      const ind = ch.inds.list.find(x => String(x.uid) === row.dataset.uid);
      if (!ind) return;
      if (act === 'eye') { ch.inds.toggle(ind.uid); this.app.save(); ch.invalidate(); this.schedule(); return; }
      if (act === 'del') { ch.inds.remove(ind.uid); this.app.renderTicker(); this.schedule(); return; }
      this.app.openIndicatorSettings && this.app.openIndicatorSettings(ch, ind);
    }
  }
  onDblClick(e) {
    const ch = this.chart; if (!ch) return;
    const row = e.target.closest('.obj-row[data-kind=draw]'); if (!row) return;
    const item = ch.drawings.items.find(x => String(x.id) === row.dataset.id);
    if (!item) return;
    const nameEl = row.querySelector('.obj-name');
    const inp = document.createElement('input');
    inp.className = 'obj-rename'; inp.value = item.name || ch.drawings.label(item);
    nameEl.replaceWith(inp); inp.focus(); inp.select();
    let done = false;
    const fin = ok => {
      if (done) return; done = true;
      if (ok && inp.value.trim()) ch.drawings.rename(item, inp.value.trim());
      this.schedule();
    };
    inp.onkeydown = ev => { ev.stopPropagation(); if (ev.key === 'Enter') fin(true); if (ev.key === 'Escape') fin(false); };
    inp.onblur = () => fin(true);
  }
}
