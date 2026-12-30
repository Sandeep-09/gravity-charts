// Chart settings window: tabs, search, reset. Every change shows on the chart at once.
import { icon } from '../../icons.js';
import { openDialog, toast } from '../popover.js';
import { escapeHTML } from '../../util.js';
import { symbolName } from '../alerts.js';
import { STUDY, studyTitle } from '../../chart/studies.js';
import { TABS, settings, findSettings, change, reset } from './schema.js';

export function openChartSettings(app, zones, tab = 'appearance') {
  const ch = app.active, list = settings(zones); let everyChart = false;
  openDialog((d, close) => {
    d.classList.add('card', 'cs-dialog');
    d.innerHTML = `<div class="dlg-head">Chart settings<small>${escapeHTML(symbolName(ch.s.root))}</small><span class="sp"></span><button data-close aria-label="Close">${icon('x', 16, 1.8)}</button></div>
      <input type="search" class="cs-find" placeholder="Search settings" aria-label="Search settings" data-autofocus>
      <div class="cs-main"><div class="cs-tabs" role="tablist" aria-orientation="vertical">${TABS.map(([id, name]) => `<button role="tab" id="cs-tab-${id}" data-tab="${id}" aria-controls="cs-rows">${name}</button>`).join('')}</div>
      <div class="cs-rows" id="cs-rows" role="tabpanel"></div></div>
      <div class="dlg-foot"><label class="cs-all"><input type="checkbox"> Change every chart in this layout</label><span class="sp"></span><button class="btn" data-reset></button><button class="btn primary" data-close>Done</button></div>`;
    const rows = d.querySelector('.cs-rows'), find = d.querySelector('.cs-find'), all = d.querySelector('.cs-all');
    all.classList.toggle('hidden', app.charts.length < 2);
    const charts = () => everyChart ? [ch, ...app.charts.filter(c => c !== ch)] : [ch], ctx = { app, ch };
    const row = s => {
      const why = s.off?.(ctx), v = s.get(ctx), id = 'cs-' + s.id, note = why || s.hint;
      const input = s.type === 'toggle' ? `<button class="cs-switch" id="${id}" role="switch" aria-checked="${v}" data-s="${s.id}" ${why ? 'disabled' : ''}><span class="switch${v ? ' on' : ''}"></span></button>`
        : `<select id="${id}" data-s="${s.id}" ${why ? 'disabled' : ''}>${s.options.map(([o, name]) => `<option value="${o}"${o === v ? ' selected' : ''}>${escapeHTML(name)}</option>`).join('')}</select>`;
      return `<div class="cs-row"><label for="${id}">${escapeHTML(s.label)}${s.scope === 'app' && app.charts.length > 1 ? '<i>all charts</i>' : ''}${note ? `<small>${escapeHTML(note)}</small>` : ''}</label>${input}</div>`;
    };
    const tools = () => [...Object.keys(STUDY).filter(id => ch.studyOn(id)).map(id => ({ key: 's:' + id, name: studyTitle(STUDY[id], ch.s.root), on: ch.studyVis(id) })), ...ch.inds.list.map(x => ({ key: 'i:' + x.uid, name: x.def.title, on: x.visible }))];
    const toolRow = t => `<div class="cs-row cs-tool" data-key="${t.key}"><span class="grow">${escapeHTML(t.name)}</span>
      <button data-do="show" aria-label="${t.on ? 'Hide' : 'Show'} ${escapeHTML(t.name)}" title="${t.on ? 'Hide' : 'Show'}">${icon(t.on ? 'eye' : 'eye-off', 15, 1.6)}</button><button data-do="edit" aria-label="Settings of ${escapeHTML(t.name)}" title="Settings">${icon('settings-2', 15, 1.6)}</button><button data-do="remove" aria-label="Remove ${escapeHTML(t.name)}" title="Remove">${icon('trash-2', 15, 1.6)}</button></div>`;
    const render = () => {
      const q = find.value.trim();
      d.querySelectorAll('[data-tab]').forEach(b => { const on = !q && b.dataset.tab === tab; b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on)); b.tabIndex = b.dataset.tab === tab ? 0 : -1; });
      const mine = tools().filter(t => !q || t.name.toLowerCase().includes(q.toLowerCase())), groups = q ? TABS : TABS.filter(t => t[0] === tab), found = q ? findSettings(list, q) : list;
      rows.innerHTML = groups.map(([id, name]) => {
        const html = id === 'indicators' ? mine.map(toolRow).join('') : found.filter(s => s.tab === id).map(row).join('');
        return html && (q ? `<h3>${name}</h3>` : '') + html;
      }).join('') || `<div class="empty">${q ? 'No setting matches.' : 'This chart has no indicators or order-flow studies.'}</div>`;
      if (!q && tab === 'indicators') rows.insertAdjacentHTML('beforeend', '<button class="btn cs-add" data-add>Add an indicator</button>');
      const r = d.querySelector('[data-reset]'); r.classList.toggle('hidden', !!q || tab === 'indicators'); all.classList.toggle('hidden', app.charts.length < 2 || (!q && tab === 'indicators')); r.textContent = `Reset ${TABS.find(t => t[0] === tab)[1].toLowerCase()}`;
    };
    const apply = (id, v) => { change(list.find(s => s.id === id), app, charts(), v); app.refreshCharts(); render(); rows.querySelector('#cs-' + id)?.focus(); };
    rows.addEventListener('change', e => { if (e.target.matches('select')) apply(e.target.dataset.s, e.target.value); });
    d.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      if ('close' in b.dataset) return close();
      if (b.dataset.tab) { tab = b.dataset.tab; find.value = ''; return render(); }
      if (b.matches('.cs-switch')) return apply(b.dataset.s, b.getAttribute('aria-checked') !== 'true');
      if ('add' in b.dataset) { close(); return app.openIndicatorsDialog(); }
      if ('reset' in b.dataset) { reset(list.filter(s => s.tab === tab), app, charts()); app.refreshCharts(); render(); return toast('Reset to the defaults', 1500); }
      const tool = b.closest('.cs-tool'); if (!tool) return;
      const kind = tool.dataset.key[0], id = tool.dataset.key.slice(2), act = b.dataset.do;
      if (act === 'edit') { close(); return kind === 's' ? app.openStudySettings(ch, id) : app.openIndicatorSettings(ch, ch.inds.list.find(x => x.uid === +id)); }
      if (act === 'show') kind === 's' ? ch.toggleStudyHidden(id) : ch.inds.toggle(+id);
      if (act === 'remove') kind === 's' ? ch.setStudy(id, false) : ch.inds.remove(+id);
      app.renderTicker(); render(); (rows.querySelector(`[data-key="${tool.dataset.key}"] [data-do=${act}]`) || find).focus();
    });
    d.querySelector('.cs-tabs').addEventListener('keydown', e => {
      const step = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (!step) return;
      e.preventDefault(); const i = TABS.findIndex(t => t[0] === tab); tab = TABS[(i + step + TABS.length) % TABS.length][0]; find.value = ''; render(); d.querySelector(`[data-tab=${tab}]`).focus();
    });
    find.oninput = render;
    all.querySelector('input').onchange = e => { everyChart = e.target.checked; };
    render();
  });
}
