// The "Sets and folders" menu of the drawing toolbar, for the active chart.
import { icon } from '../../icons.js';
import { sec, toast } from '../../ui/popover.js';
import { escapeHTML } from '../../util.js';
import { loadSets, deleteSet, groupByFolder } from './transfer.js';

const btn = (act, ic, label, on) => `<button data-a="${act}" class="${on ? 'on' : ''}" data-tip="${label}" aria-label="${label}">${icon(ic, 14, 1.8)}</button>`;
const count = n => `${n} drawing${n === 1 ? '' : 's'}`;

export function buildLibraryMenu(el, app, place) {
  el.classList.add('draw-library');
  const manager = () => app.active?.drawings;
  const render = () => {
    const m = manager();
    el.replaceChildren();
    if (!m) { sec(el, 'No chart'); return; }
    renderSets(el, m, render);
    renderFolders(el, m, render);
    place(); // the menu grows and shrinks with its lists
  };
  render();
}

function renderSets(el, m, render) {
  sec(el, 'Drawing sets');
  const form = document.createElement('form');
  form.className = 'dl-save';
  form.innerHTML = `<input type="text" maxlength="40" placeholder="Name for this chart's drawings" aria-label="Set name"><button class="btn" ${m.items.length ? '' : 'disabled'}>Save</button>`;
  form.onsubmit = e => {
    e.preventDefault();
    const name = form.querySelector('input').value.trim();
    if (!name) { form.querySelector('input').focus(); return; }
    if (!m.saveSet(name)) { toast('The set could not be saved. This browser has no space left.', 4000); return; }
    render();
  };
  el.append(form);
  const sets = loadSets().sort((a, b) => (b.symbol === m.root) - (a.symbol === m.root) || a.name.localeCompare(b.name));
  if (!sets.length) note(el, 'No saved sets yet.');
  for (const s of sets) {
    const row = document.createElement('div');
    row.className = 'dl-row';
    row.innerHTML = `<button class="dl-main" data-a="add" data-tip="Add to this chart"><span>${escapeHTML(s.name)}</span><small>${escapeHTML(String(s.symbol).replace(/^EQ:/, ''))} · ${count(s.items.length)}</small></button>
      ${btn('replace', 'refresh-cw', "Replace this chart's own drawings")}${btn('del', 'trash-2', 'Delete set')}`;
    row.onclick = e => {
      const b = e.target.closest('[data-a]'); if (!b) return;
      if (b.dataset.a === 'del') {
        if (!b.classList.contains('sure')) { b.classList.add('sure'); b.textContent = 'Delete?'; b.setAttribute('aria-label', 'Confirm deleting this set'); return; }
        deleteSet(s.id);
      } else m.insert(s, { replace: b.dataset.a === 'replace' });
      render();
    };
    el.append(row);
  }
}

function renderFolders(el, m, render) {
  sec(el, 'Folders');
  const groups = groupByFolder(m.items).filter(g => g.name);
  if (!groups.length) note(el, 'Select a drawing and use its ⋯ menu to put it in a folder.');
  for (const g of groups) {
    const hidden = g.items.every(d => d.hidden), locked = g.items.every(d => d.locked);
    const row = document.createElement('div');
    row.className = 'dl-row' + (hidden ? ' off' : '');
    row.innerHTML = `<input class="dl-name" type="text" maxlength="40" value="${escapeHTML(g.name)}" aria-label="Folder name"><small>${g.items.length}</small>
      ${btn('eye', hidden ? 'eye-off' : 'eye', hidden ? 'Show folder' : 'Hide folder')}${btn('lock', locked ? 'lock' : 'lock-open', locked ? 'Unlock folder' : 'Lock folder', locked)}
      ${btn('ungroup', 'x', 'Remove folder, keep its drawings')}${btn('del', 'trash-2', 'Delete folder and its drawings')}`;
    row.querySelector('input').onchange = e => { if (e.target.value.trim()) m.setFolder(g.items, e.target.value); render(); };
    row.onclick = e => {
      const act = e.target.closest('[data-a]')?.dataset.a; if (!act) return;
      if (act === 'eye') m.setFolderFlag(g.name, 'hidden', !hidden);
      if (act === 'lock') m.setFolderFlag(g.name, 'locked', !locked);
      if (act === 'ungroup') m.setFolder(g.items, '');
      if (act === 'del') m.deleteFolder(g.name);
      render();
    };
    el.append(row);
  }
}

function note(el, text) { const d = document.createElement('div'); d.className = 'dl-note'; d.textContent = text; el.append(d); }
