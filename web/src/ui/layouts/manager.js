// Layout manager: every saved layout and chart template, with search, copies, files and a read-only view.
import { icon } from '../../icons.js';
import { openDialog, openPopover, sec, sep, item, toggleItem, toast } from '../popover.js';
import { escapeHTML } from '../../util.js';
import { symbolName } from '../alerts.js';
import { layoutLabel, layoutIcon, mountGridPicker } from './grid.js';
import { findLayouts, openTabs, openLayout, duplicateLayout, deleteLayout, closeTab, exportLayout, parseLayoutFile, addLayout, templates, saveTemplate, deleteTemplate, applyTemplate } from './workspaces.js';
import { SYNC_KINDS } from './sync.js';

const MAX_FILE = 16 * 1024 * 1024;
export const viewUrl = id => '/?' + new URLSearchParams({ view: String(id) });

// Grid picker and sync switches, from the top bar.
export function openLayoutMenu(app, anchor) {
  openPopover(anchor, (el, close) => {
    el.style.width = '240px';
    sec(el, 'Charts');
    mountGridPicker(el, { value: app.ws.layout, onPick: id => { close(); app.setLayout(id); } });
    sep(el); sec(el, 'Sync');
    for (const [kind, label] of SYNC_KINDS) toggleItem(el, { label, on: app.sync.on(kind), onChange: v => app.sync.set(kind, v) });
    toggleItem(el, { label: 'Sync crosshair', on: app.state.syncCrosshair !== false, onChange: v => { app.state.syncCrosshair = v; app.save(); } });
    sep(el);
    item(el, { label: 'All layouts and templates…', ic: `<span class="mi-glyph">${icon('layout-grid', 15, 1.6)}</span>`, onClick: () => { close(); openLayoutManager(app); } });
  });
}

function download(name, data) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' })), a = document.createElement('a');
  a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 2000);
}
const fileName = name => `gravity-layout-${name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40) || 'layout'}.json`;

export function openLayoutManager(app, tab = 'layouts') {
  openDialog((d, close) => {
    d.classList.add('card', 'layout-dialog');
    d.innerHTML = `<div class="dlg-head">Layouts<span class="sp"></span><button data-act="close" aria-label="Close">${icon('x', 16, 1.8)}</button></div>
      <div class="ld-bar"><div class="ld-tabs" role="tablist"><button role="tab" data-tab="layouts">Layouts</button><button role="tab" data-tab="templates">Chart templates</button></div>
        <input type="search" placeholder="Search name or symbol" aria-label="Search" data-autofocus></div>
      <div class="dlg-body ld-list"></div>
      <div class="dlg-foot"></div><input type="file" accept=".json,application/json" class="hidden" aria-hidden="true" tabindex="-1">`;
    const list = d.querySelector('.ld-list'), find = d.querySelector('input[type=search]'), foot = d.querySelector('.dlg-foot'), file = d.querySelector('input[type=file]');
    let sure = null; // the row whose Delete was pressed once
    const st = app.state;
    const show = () => { app.save(); app.mountCharts(); };
    const button = (act, ic, label, on) => `<button data-act="${act}" title="${label}" aria-label="${label}"${on == null ? '' : ` aria-pressed="${!!on}"`} class="${on ? 'on' : ''}">${icon(ic, 15, 1.6)}</button>`;

    const layoutRows = () => {
      const open = new Set(openTabs(st).map(t => t.i));
      return findLayouts(st, find.value).map(({ w, i }) => {
        const n = w.charts.length, symbols = [...new Set(w.charts.map(c => symbolName(c.root)))].slice(0, 6).join(', ');
        return `<div class="ld-row${i === st.ws ? ' now' : ''}" data-i="${i}">
          ${button('fav', 'star', w.favourite ? 'Remove from favourites' : 'Add to favourites', !!w.favourite)}
          <button class="ld-main" data-act="open"><span class="ld-grid">${layoutIcon(w.layout)}</span><span class="grow"><b>${escapeHTML(w.name)}</b><small>${escapeHTML(n ? `${layoutLabel(w.layout)} · ${symbols}` : 'New chart')}</small></span><em>${i === st.ws ? 'On screen' : open.has(i) ? 'Open' : ''}</em></button>
          ${sure === i ? `<button class="btn danger" data-act="yes">Delete</button><button class="btn" data-act="no">Keep</button>` : button('pin', 'pin', w.pinned ? 'Unpin tab' : 'Pin tab', !!w.pinned) + button('rename', 'pencil', 'Rename') + button('copy', 'columns-2', 'Duplicate') + button('export', 'arrow-up-from-line', 'Export to a file') + button('view', 'eye', 'Open a read-only view') + (st.workspaces.length > 1 ? button('delete', 'trash-2', 'Delete') : '')}
        </div>`;
      }).join('') || '<div class="empty">No layout matches.</div>';
    };
    const templateRows = () => {
      const q = find.value.trim().toLowerCase();
      return templates(st).filter(t => t.name.toLowerCase().includes(q)).map(t => `<div class="ld-row" data-t="${t.id}">
        <button class="ld-main" data-act="use"><span class="grow"><b>${escapeHTML(t.name)}</b><small>${escapeHTML(t.chart.type || 'candles')} · ${(t.chart.indicators || []).length} indicators</small></span><em>Apply to the active chart</em></button>${button('drop', 'trash-2', 'Delete template')}</div>`).join('')
        || `<div class="empty">${q ? 'No template matches.' : 'A template keeps the chart type, indicators, studies and settings of a chart, but not its symbol, interval or drawings.'}</div>`;
    };
    const render = () => {
      d.querySelectorAll('[data-tab]').forEach(b => { const on = b.dataset.tab === tab; b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on)); });
      list.innerHTML = tab === 'layouts' ? layoutRows() : templateRows();
      foot.innerHTML = tab === 'layouts' ? '<button class="btn" data-act="import">Import file</button><button class="btn primary" data-act="new">New layout</button>'
        : '<form class="ld-save"><input type="text" maxlength="40" placeholder="Template name" aria-label="Template name" required><button class="btn primary">Save active chart as template</button></form>';
      const form = foot.querySelector('form');
      if (form) form.onsubmit = e => { e.preventDefault(); const t = saveTemplate(st, form.querySelector('input').value, app.active.s); app.save(); render(); toast(`Saved template <b>${escapeHTML(t.name)}</b>`, 2000); };
    };
    const rename = (row, w) => {
      const inp = document.createElement('input'); inp.value = w.name; inp.maxLength = 40; inp.className = 'ld-name'; inp.setAttribute('aria-label', 'Layout name');
      const main = row.querySelector('.ld-main'); main.replaceWith(inp); inp.focus(); inp.select();
      let done = false; const end = ok => { if (done) return; done = true; if (ok && inp.value.trim()) { w.name = inp.value.trim(); app.save(); app.renderTabs(); } render(); };
      inp.onkeydown = e => { if (e.key === 'Enter') end(true); }; inp.onblur = () => end(true);
      inp.addEventListener('dialog-escape', e => { e.preventDefault(); end(false); });
    };
    const acts = {
      close, fav(w) { w.favourite = !w.favourite; }, pin(w) { w.pinned = !w.pinned; if (w.pinned) delete w.closed; app.renderTabs(); },
      open(w, i) { close(); openLayout(st, i); show(); return true; }, rename(w, i, row) { rename(row, w); return true; },
      copy(w, i) { duplicateLayout(st, i); app.renderTabs(); }, export(w) { download(fileName(w.name), exportLayout(w)); },
      view(w) { app.saver.flush(); window.open(viewUrl(w.id), '_blank', 'noopener'); },
      delete(w, i) { sure = i; }, no() { sure = null; }, yes(w, i) { sure = null; const shown = i === st.ws; if (deleteLayout(st, i)) shown ? show() : app.renderTabs(); },
      import() { file.click(); return true; }, new() { close(); app.newLayout(); return true; },
      use(w, i, row) { const t = templates(st).find(x => x.id === +row.dataset.t); if (t) useTemplate(app, t); close(); return true; },
      drop(w, i, row) { deleteTemplate(st, +row.dataset.t); },
    };
    d.addEventListener('click', e => {
      const t = e.target.closest('[data-tab]'); if (t) { tab = t.dataset.tab; find.value = ''; sure = null; render(); return; }
      const b = e.target.closest('[data-act]'); if (!b) return;
      const row = b.closest('.ld-row'), i = row?.dataset.i != null ? +row.dataset.i : -1;
      if (acts[b.dataset.act](st.workspaces[i], i, row)) return;
      if (b.dataset.act === 'close') return;
      app.save(); render();
      (list.querySelector(`[data-i="${i}"] [data-act=${b.dataset.act === 'delete' ? 'no' : b.dataset.act}]`) || find).focus();
    });
    file.onchange = async () => {
      const f = file.files[0]; file.value = ''; if (!f) return;
      try {
        if (f.size > MAX_FILE) throw new Error('This file is too large for a layout.');
        const w = parseLayoutFile(await f.text(), app.supportsSymbol);
        close(); addLayout(st, w); show(); toast(`Imported <b>${escapeHTML(w.name)}</b>`, 2500);
      } catch (err) { toast(escapeHTML(err.message), 5000); }
    };
    find.oninput = () => { sure = null; render(); };
    render();
  });
}
export function useTemplate(app, template) {
  applyTemplate(app.active.s, template); app.save(); app.mountCharts();
  toast(`Applied <b>${escapeHTML(template.name)}</b>`, 1800);
}
export function closeLayoutTab(app, i) {
  const { name, id } = app.state.workspaces[i], shown = i === app.state.ws;
  if (!closeTab(app.state, i)) return;
  app.save(); shown ? app.mountCharts() : app.renderTabs();
  toast(`Closed <b>${escapeHTML(name)}</b>. It stays in Layouts. <button class="btn" style="margin-left:8px" data-reopen>Reopen</button>`, 6000);
  const b = document.querySelector('.toast-wrap .toast:last-child [data-reopen]');
  if (b) b.onclick = () => { b.closest('.toast').remove(); const at = app.state.workspaces.findIndex(w => w.id === id); if (openLayout(app.state, at)) { app.save(); app.mountCharts(); } };
}
