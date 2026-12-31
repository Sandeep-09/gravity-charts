// Left drawing toolbar: one button per tool group that remembers the last tool, a corner flyout,
// and the toggles from the spec (magnet, stay in mode, lock, hide, delete, measure, zoom, crosshair).
import { icon, ICONS } from '../../icons.js';
import { openPopover, sec, item, sep } from '../../ui/popover.js';
import { clamp, escapeHTML } from '../../util.js';
import { TOOL_GROUPS, TOOL_LIST, toolDef } from './types.js';
import { searchTools } from './tool-search.js';
import { getClipboard } from './transfer.js';
import { buildLibraryMenu } from './library-menu.js';

const SHORTCUTS = {
  trend: ['⌥', 'T'], ray: ['⌥', 'R'], hline: ['⌥', 'H'], vline: ['⌥', 'V'],
  rect: ['⌥', '⇧', 'R'], text: ['⌥', 'X'], fibRetracement: ['⌥', 'F'], measure: ['⇧', 'drag'],
};
const CROSSHAIR_MODES = [
  { id: 'crosshair', label: 'Crosshair', tip: 'Crosshair cursor' },
  { id: 'dot', label: 'Dot', tip: 'Dot cursor' },
  { id: 'default', label: 'Arrow', tip: 'Default arrow cursor' },
];
const MAGNET_MODES = { false: 'Magnet off', weak: 'Magnet: weak snap (12 px)', strong: 'Magnet: strong snap' };
const HINTS = { pencil: 'hold still at the end for a clean line or box' };
const groupTip = (tool, grp) => `${tool.name} (${HINTS[tool.id] ? HINTS[tool.id] + '; ' : ''}right-click for all ${grp.tools.length})`;
const toolIcon = (name, size = 23, sw = 1.5) => icon(ICONS[name] ? name : 'square', size, sw);

export class DrawToolbar {
  constructor(app, el) {
    this.app = app;
    this.el = el || document.getElementById('drawbar');
    this.tri = '<svg class="tri" viewBox="0 0 4 4" aria-hidden="true"><path d="M0 4L4 4L4 0Z" fill="currentColor"/></svg>';
    this.el.innerHTML = this.html();
    this.bind();
    this.render();
  }
  html() {
    const g = TOOL_GROUPS.map(grp => {
      const cur = this.current(grp);
      return `<button class="dt" data-group="${grp.id}" data-tool="${cur.id}" data-tip="${escapeHTML(groupTip(cur, grp))}" data-tip-side="right" aria-label="${escapeHTML(grp.name)}">${toolIcon(cur.icon)}${grp.tools.length > 1 ? this.tri : ''}</button>`;
    }).join('');
    return `<button class="dt" data-tool="cursor" data-tip="Crosshair" data-tip-side="right" aria-label="Crosshair">${icon('crosshair', 23, 1.5)}</button>
      <button class="dt" data-act="search" data-tip="Find a drawing tool" data-tip-side="right" aria-label="Find a drawing tool">${icon('search', 23, 1.5)}</button>` + g +
      `<span class="dt-sep"></span>
      <button class="dt" data-tool="measure" data-tip="Measure" data-kbd="⇧ drag" data-tip-side="right" aria-label="Measure">${icon('ruler', 23, 1.5)}</button>
      <button class="dt" data-toggle="magnet" data-tip="Magnet" data-tip-side="right" aria-label="Magnet">${icon('magnet', 23, 1.5)}</button>
      <button class="dt" data-toggle="stayInDrawMode" data-tip="Stay in drawing mode" data-tip-side="right" aria-label="Stay in drawing mode">${icon('pencil', 23, 1.5)}</button>
      <button class="dt" data-toggle="lockDrawings" data-tip="Lock all drawings" data-tip-side="right" aria-label="Lock all drawings">${icon('lock-open', 23, 1.5)}</button>
      <button class="dt" data-toggle="hideDrawings" data-tip="Hide all drawings" data-tip-side="right" aria-label="Hide all drawings">${icon('eye-off', 23, 1.5)}</button>
      <button class="dt" data-act="library" data-tip="Drawing sets and folders" data-tip-side="right" aria-label="Drawing sets and folders">${icon('list', 23, 1.5)}</button>
      <button class="dt" data-act="deleteAll" data-tip="Remove all drawings" data-tip-side="right" aria-label="Remove all drawings">${icon('trash-2', 23, 1.5)}</button>
      <span class="dt-sep"></span>
      <button class="dt" data-toggle="zoomMode" data-tip="Drag to zoom" data-tip-side="right" aria-label="Drag to zoom">${icon('zoom-in', 23, 1.5)}</button>
      <button class="dt" data-cross="1" data-tip="Crosshair mode" data-tip-side="right" aria-label="Crosshair mode">${icon('crosshair', 23, 1.5)}${this.tri}</button>
      <span class="dt-spacer"></span>
      <button class="dt-collapse" data-tip="Hide toolbar" data-tip-side="right" aria-label="Hide toolbar">${icon('chevron-left', 14, 1.8)}</button>`;
  }
  current(grp) {
    const id = this.app.state.groupTool?.[grp.id];
    return toolDef(id) && grp.tools.includes(toolDef(id)) ? toolDef(id) : grp.tools[0];
  }
  bind() {
    this.el.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.classList.contains('dt-collapse')) {
        const collapsed = this.el.classList.toggle('collapsed');
        b.setAttribute('aria-label', collapsed ? 'Show toolbar' : 'Hide toolbar');
        b.dataset.tip = collapsed ? 'Show toolbar' : 'Hide toolbar';
        this.app.resizeAll(); return;
      }
      if (b.dataset.group) {
        const r = b.getBoundingClientRect();
        const corner = e.clientX - r.left > r.width - 13 && e.clientY - r.top > r.height - 13;
        if (corner) return this.openGroup(b);
        const cur = b.dataset.tool;
        return this.app.setTool(cur === this.app.tool && cur !== 'cursor' ? 'cursor' : cur);
      }
      if (b.dataset.tool) {
        const next = b.dataset.tool === this.app.tool && b.dataset.tool !== 'cursor' ? 'cursor' : b.dataset.tool;
        return this.app.setTool(next);
      }
      if (b.dataset.toggle) return this.toggle(b.dataset.toggle);
      if (b.dataset.act === 'search') return this.openSearch(b);
      if (b.dataset.act === 'library') return this.flyout(b, 300, (el, close, place) => buildLibraryMenu(el, this.app, place));
      if (b.dataset.act === 'deleteAll') return this.app.deleteDrawings();
      if (b.dataset.cross) return this.crosshairMenu(b);
    });
    this.el.addEventListener('contextmenu', e => {
      const b = e.target.closest('[data-group]');
      if (b) { e.preventDefault(); this.openGroup(b); }
      const c = e.target.closest('[data-cross], [data-toggle=magnet]');
      if (c) { e.preventDefault(); this.crosshairMenu(c); }
    });
    document.addEventListener('keydown', e => this.onKey(e));
  }
  // copy, paste and duplicate on the active chart
  onKey(e) {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.target.closest?.('input, select, textarea') || document.querySelector('.backdrop')) return;
    const d = this.app.active?.drawings;
    if (!d || !['KeyC', 'KeyV', 'KeyD'].includes(e.code)) return;
    if (e.code === 'KeyV' ? !getClipboard() : !d.sel) return;
    if (e.code === 'KeyC' && String(window.getSelection())) return; // the user is copying text
    e.preventDefault();
    if (e.code === 'KeyC') d.copy(); else if (e.code === 'KeyV') d.paste(); else d.duplicate();
  }
  openSearch(btn) {
    this.flyout(btn, 270, (el, close) => {
      const input = document.createElement('input');
      input.type = 'text'; input.className = 'dt-search'; input.placeholder = 'Find a tool by name'; input.setAttribute('aria-label', 'Find a tool by name');
      const list = document.createElement('div');
      list.className = 'dt-found';
      el.append(input, list);
      let found = [], at = 0;
      const pick = tool => { close(); this.app.setTool(tool.id); };
      const mark = () => [...list.querySelectorAll('.mi')].forEach((b, i) => { b.classList.toggle('sel', i === at); if (i === at) b.scrollIntoView({ block: 'nearest' }); });
      const render = () => {
        found = searchTools(TOOL_LIST, input.value); at = 0;
        list.replaceChildren();
        for (const t of found) item(list, { label: escapeHTML(t.name), ic: `<span class="mi-glyph">${toolIcon(t.icon, 19, 1.5)}</span>`, kbd: SHORTCUTS[t.id] || null, onClick: () => pick(t) });
        if (!found.length) { const none = document.createElement('div'); none.className = 'dl-note'; none.textContent = 'No tool has that name.'; list.append(none); }
        mark();
      };
      input.oninput = render;
      input.onkeydown = e => {
        if (e.key === 'Enter' && found[at]) { e.preventDefault(); pick(found[at]); }
        const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
        if (step && found.length) { e.preventDefault(); at = (at + step + found.length) % found.length; mark(); }
      };
      render();
    })?.querySelector('input').focus();
  }
  openGroup(btn) {
    const grp = TOOL_GROUPS.find(g => g.id === btn.dataset.group);
    if (!grp) return;
    this.flyout(btn, 252, (el, close) => {
      sec(el, grp.name);
      for (const t of grp.tools) {
        item(el, {
          label: escapeHTML(t.name),
          ic: `<span class="mi-glyph">${toolIcon(t.icon, 19, 1.5)}</span>`,
          kbd: SHORTCUTS[t.id] || null,
          sel: this.app.tool === t.id,
          onClick: () => { close(); this.app.setTool(t.id); },
        });
      }
    });
  }
  // flyouts open beside the left toolbar, never over the chart's own menu
  flyout(btn, width, build) {
    const place = el => {
      const r = btn.getBoundingClientRect();
      el.style.left = Math.round(r.right + 8) + 'px';
      el.style.top = Math.round(clamp(r.top - 6, 8, Math.max(8, window.innerHeight - el.offsetHeight - 8))) + 'px';
    };
    const el = openPopover(btn, (el, close) => { el.style.width = width + 'px'; el.classList.add('draw-flyout'); build(el, close, () => place(el)); });
    if (el) place(el);
    return el;
  }
  toggle(key) {
    const app = this.app;
    if (key === 'magnet') {
      const order = [false, 'weak', 'strong'];
      const i = order.indexOf(app.magnet || false);
      app.magnet = order[(i + 1) % order.length];
      app.state.magnet = app.magnet;
    } else if (key === 'crosshairMode') {
      return this.cycleCrosshair();
    } else {
      app[key] = !app[key];
      app.state[key] = app[key];
    }
    app.save();
    this.render();
    this.app.applyCursor && this.app.applyCursor();
    for (const c of app.charts) c.invalidate();
  }
  cycleCrosshair() {
    const modes = CROSSHAIR_MODES.map(m => m.id);
    const i = modes.indexOf(this.app.crosshairMode || 'crosshair');
    this.app.crosshairMode = modes[(i + 1) % modes.length];
    this.app.state.crosshairMode = this.app.crosshairMode;
    this.app.save();
    this.render();
    this.app.applyCursor && this.app.applyCursor();
  }
  crosshairMenu(btn) {
    openPopover(btn, (el, close) => {
      el.style.width = '210px';
      sec(el, 'Crosshair');
      for (const m of CROSSHAIR_MODES) {
        item(el, { label: m.label, sel: (this.app.crosshairMode || 'crosshair') === m.id, check: (this.app.crosshairMode || 'crosshair') === m.id, onClick: () => { this.app.crosshairMode = m.id; this.app.state.crosshairMode = m.id; this.app.save(); this.render(); this.app.applyCursor && this.app.applyCursor(); close(); } });
      }
      sep(el);
      sec(el, 'Magnet');
      for (const [mode, label] of [[false, 'Off'], ['weak', 'Weak (12 px)'], ['strong', 'Strong (always)']]) {
        const on = (this.app.magnet || false) === mode;
        item(el, { label, sel: on, check: on, onClick: () => { this.app.magnet = mode; this.app.state.magnet = mode; this.app.save(); this.render(); close(); } });
      }
    });
  }
  render() {
    const app = this.app;
    const groups = [...this.el.querySelectorAll('[data-group]')].map(b => b.dataset.group);
    if (groups.join('|') !== TOOL_GROUPS.map(g => g.id).join('|')) this.el.innerHTML = this.html();
    this.el.querySelectorAll('[data-group]').forEach(b => {
      const grp = TOOL_GROUPS.find(g => g.id === b.dataset.group);
      const cur = this.current(grp);
      b.dataset.tool = cur.id;
      b.dataset.tip = groupTip(cur, grp);
      b.innerHTML = toolIcon(cur.icon) + (grp.tools.length > 1 ? this.tri : '');
      b.classList.toggle('active', app.tool === cur.id);
    });
    this.el.querySelectorAll('[data-tool]').forEach(b => { if (!b.dataset.group) b.classList.toggle('active', b.dataset.tool === app.tool); });
    const magnet = this.el.querySelector('[data-toggle=magnet]');
    if (magnet) {
      const mode = app.magnet || false;
      magnet.classList.toggle('on', !!mode);
      magnet.dataset.tip = MAGNET_MODES[mode] || 'Magnet';
      magnet.innerHTML = icon(mode === 'strong' ? 'pin' : 'magnet', 23, 1.5);
    }
    for (const key of ['stayInDrawMode', 'lockDrawings', 'hideDrawings']) {
      const b = this.el.querySelector(`[data-toggle=${key}]`);
      if (!b) continue;
      b.classList.toggle('on', !!app[key]);
      b.setAttribute('aria-pressed', app[key] ? 'true' : 'false');
      if (key === 'lockDrawings') b.innerHTML = icon(app[key] ? 'lock' : 'lock-open', 23, 1.5);
      if (key === 'hideDrawings') b.innerHTML = icon(app[key] ? 'eye' : 'eye-off', 23, 1.5);
    }
    const zoom = this.el.querySelector('[data-toggle=zoomMode]');
    if (zoom) { zoom.classList.toggle('on', !!app.zoomMode); zoom.innerHTML = icon(app.zoomMode ? 'zoom-out' : 'zoom-in', 23, 1.5); zoom.dataset.tip = app.zoomMode ? 'Drag to zoom (on)' : 'Drag to zoom'; }
    const cross = this.el.querySelector('[data-cross]');
    if (cross) {
      const mode = app.crosshairMode || 'crosshair';
      cross.classList.toggle('on', mode !== 'crosshair');
      cross.innerHTML = icon(mode === 'dot' ? 'circle-dot' : 'crosshair', 23, 1.5) + this.tri;
      cross.dataset.tip = `Crosshair: ${CROSSHAIR_MODES.find(m => m.id === mode)?.label || 'Crosshair'}`;
    }
  }
}
