// Style / Text / Coordinates / Visibility settings for a drawing, plus fib level editing,
// templates and a per-tool default style.
import { icon } from '../../icons.js';
import { openDialog, toast } from '../../ui/popover.js';
import { TFS, tfLabel, escapeHTML } from '../../util.js';
import { toHex } from './color.js';
import { toolDef, LEVEL_TOOLS } from './types.js';
import { levelColor, defaultLevels } from './levels.js';
import { loadTemplates, saveTemplate, deleteTemplate, setToolDefault, styleOf, loadDefaults, clearToolDefault } from './store.js';

let lastTab = 'style';

export function openDrawingSettings(manager, item) {
  if (!item) return;
  const def = toolDef(item.type);
  openDialog((d, close) => {
    d.classList.add('card', 'draw-settings');
    d.style.width = 'min(600px, calc(100vw - 32px))';
    d.innerHTML = `<div class="dlg-head"><span>${escapeHTML(item.name || def?.name || 'Drawing')}</span><span class="sp"></span><button data-a="close" aria-label="Close">${icon('x', 16, 1.8)}</button></div>
      <div class="seg draw-tabs" role="tablist">
        <button data-t="style" role="tab">Style</button><button data-t="text" role="tab">Text</button>
        <button data-t="coords" role="tab">Coordinates</button><button data-t="vis" role="tab">Visibility</button>
      </div>
      <div class="draw-settings-body"></div>
      <div class="dlg-foot draw-settings-foot">
        <button class="btn" data-a="default">Set as default</button>
        <span style="flex:1"></span>
        <button class="btn danger" data-a="del">Delete</button>
        <button class="btn primary" data-a="done">Done</button>
      </div>`;
    const body = d.querySelector('.draw-settings-body');
    const tabs = d.querySelector('.draw-tabs');
    const commit = () => { manager.save(); manager.ch.invalidate(); };
    let tab = lastTab;
    // each tab renders into a fresh pane, so its input listeners die with it
    const render = () => {
      tabs.querySelectorAll('[data-t]').forEach(b => { b.classList.toggle('active', b.dataset.t === tab); b.setAttribute('aria-selected', b.dataset.t === tab); });
      const pane = document.createElement('div');
      pane.className = 'draw-pane';
      body.replaceChildren(pane);
      if (tab === 'style') renderStyle(pane, item, def, manager, commit, render);
      else if (tab === 'text') renderText(pane, item, def, manager, commit);
      else if (tab === 'coords') renderCoords(pane, item, manager, commit);
      else renderVisibility(pane, item, manager, commit);
    };
    tabs.addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (!b) return; tab = lastTab = b.dataset.t; render(); });
    d.querySelector('[data-a=close]').onclick = close;
    d.querySelector('[data-a=done]').onclick = () => { commit(); close(); };
    d.querySelector('[data-a=del]').onclick = () => { manager.removeItem(item); close(); };
    d.querySelector('[data-a=default]').onclick = () => {
      setToolDefault(item.type, item);
      toast(`Default style saved for ${escapeHTML(def?.name || item.type)}`, 2000);
    };
    render();
  });
}

function renderStyle(body, item, def, manager, commit, rerender) {
  const isLevel = LEVEL_TOOLS.has(item.type);
  body.innerHTML = `<div class="form draw-form">
    <label>Line colour</label><span><input type="color" data-f="color" value="${toHex(item.color || '#5b9cf6')}" aria-label="Line colour"></span>
    <label>Line width</label><input type="number" data-f="width" min="0.5" max="12" step="0.5" value="${item.width ?? 1.5}" aria-label="Line width">
    <label>Line style</label><select data-f="style" aria-label="Line style">${['solid', 'dash', 'dot', 'longdash'].map(s => `<option value="${s}" ${item.style === s ? 'selected' : ''}>${s === 'dash' ? 'Dashed' : s === 'dot' ? 'Dotted' : s === 'longdash' ? 'Long dash' : 'Solid'}</option>`).join('')}</select>
    <label>Fill</label><span class="fillrow"><input type="color" data-f="fill" value="${toHex(item.fill || item.color || '#d97757')}" aria-label="Fill colour"><input type="range" data-f="fillAlpha" min="0" max="100" step="1" value="${Math.round((item.fillAlpha ?? 0.12) * 100)}" aria-label="Fill opacity"><span class="num">${Math.round((item.fillAlpha ?? 0.12) * 100)}%</span></span>
    ${(def?.baseId || item.baseId || item.type) === 'rect' ? `<label>Extend left</label><input type="checkbox" data-f="extendLeft" ${item.extendLeft ? 'checked' : ''} aria-label="Extend rectangle left"><label>Extend right</label><input type="checkbox" data-f="extendRight" ${item.extendRight ? 'checked' : ''} aria-label="Extend rectangle right">` : ''}
    <label>Text size</label><input type="number" data-f="textSize" min="8" max="72" step="1" value="${item.textSize || 12}" aria-label="Text size">
    <label>Text colour</label><span><input type="color" data-f="textColor" value="${toHex(item.textColor || item.color || '#e6e7ec')}" aria-label="Text colour"></span>
    ${item.type === 'longPosition' || item.type === 'shortPosition' || item.type === 'positionForecast' || item.type === 'ruler' ? `<label>Quantity</label><input type="number" data-f="qty" min="1" step="1" value="${item.qty || 1}" aria-label="Contracts">` : ''}
    ${item.type === 'anchoredVwap' ? `<label>Std-dev bands</label><input type="number" data-f="bands" min="0" max="3" step="1" value="${item.bands || 0}" aria-label="Standard deviation bands">` : ''}
    ${item.type === 'image' || item.type === 'iconMark' ? `<label>${item.type === 'image' ? 'Image URL' : 'Icon'}</label><span class="srcrow"><input type="text" data-f="src" value="${escapeHTML(item.src || '')}" placeholder="https://… or upload" aria-label="Image source"><button class="btn" data-a="pick">${item.type === 'image' ? 'Upload' : 'Choose'}</button></span>` : ''}
  </div>
  ${isLevel ? levelEditor(item) : ''}
  ${templatesBlock(item, manager)}

  <div class="draw-note">Coordinates stay in time and price, so the drawing survives timeframe changes.</div>`;
  const num = body.querySelector('[data-f=fillAlpha]')?.closest('.fillrow')?.querySelector('.num');
  body.addEventListener('input', e => {
    const f = e.target.dataset.f; if (!f) return;
    if (f === 'fillAlpha') {
      item.fillAlpha = +e.target.value / 100;
      if (!item.fill) item.fill = item.color || '#d97757';
      if (num) num.textContent = e.target.value + '%';
    } else if (f === 'extendLeft' || f === 'extendRight') item[f] = e.target.checked;
    else if (f === 'width' || f === 'textSize' || f === 'qty' || f === 'bands') item[f] = +e.target.value;
    else if (f === 'color') item.color = e.target.value;
    else if (f === 'fill') { item.fill = e.target.value; if (!item.fillAlpha) item.fillAlpha = 0.12; }
    else if (f === 'textColor') item.textColor = e.target.value;
    else item[f] = e.target.value;
    manager.ch.invalidate();
  });
  body.addEventListener('change', () => commit());
  const pick = body.querySelector('[data-a=pick]');
  if (pick) pick.onclick = () => { if (item.type === 'image') import('./image-dialog.js').then(m => m.openImageDialog(manager, item)); else import('./image-dialog.js').then(m => m.openIconDialog(manager, item)); };
  const lv = body.querySelector('.level-editor');
  if (lv) bindLevels(lv, item, manager, commit, rerender);
  bindTemplates(body, item, manager, commit, rerender);
}

function levelEditor(item) {
  const levels = item.levels || defaultLevels(item.type);
  item.levels = levels;
  return `<div class="level-editor">
    <div class="lvl-head"><b>Levels</b><span class="sp"></span><button class="btn" data-a="addLv">Add level</button><button class="btn" data-a="resetLv">Defaults</button></div>
    <div class="lvl-list">${levels.map((l, i) => `<div class="lvl-row" data-i="${i}">
      <input type="color" data-lv="color" value="${toHex(l.color || levelColor(i))}" aria-label="Level ${i + 1} colour">
      <input type="number" data-lv="v" step="0.1" value="${l.v}" aria-label="Level ratio">
      <input type="text" data-lv="label" value="${escapeHTML(l.label)}" aria-label="Level label">
      <input type="checkbox" data-lv="on" ${l.on !== false ? 'checked' : ''} aria-label="Show level">
      <button data-a="delLv" aria-label="Remove level">${icon('x', 13, 2)}</button>
    </div>`).join('')}</div>
    <div class="draw-note">Ratios are fractions of the anchor range (0.618 = 61.8%).</div>
  </div>`;
}

function bindLevels(root, item, manager, commit, rerender) {
  const list = root.querySelector('.lvl-list');
  root.querySelector('[data-a=addLv]').onclick = () => {
    const lv = item.levels || (item.levels = defaultLevels(item.type));
    lv.push({ v: 1, label: '100', color: levelColor(lv.length), on: true });
    commit(); rerender();
  };
  root.querySelector('[data-a=resetLv]').onclick = () => { item.levels = defaultLevels(item.type); commit(); rerender(); };
  list.addEventListener('input', e => {
    const row = e.target.closest('.lvl-row'); if (!row) return;
    const l = item.levels[+row.dataset.i]; if (!l) return;
    const k = e.target.dataset.lv;
    if (k === 'on') l.on = e.target.checked;
    else if (k === 'v') l.v = +e.target.value;
    else l[k] = e.target.value;
    manager.ch.invalidate();
  });
  list.addEventListener('change', () => commit());
  list.addEventListener('click', e => {
    const b = e.target.closest('[data-a=delLv]'); if (!b) return;
    item.levels.splice(+b.closest('.lvl-row').dataset.i, 1);
    commit(); rerender();
  });
}

function templatesBlock(item, manager) {
  const list = loadTemplates();
  const hasDefault = !!loadDefaults()[item.type];
  return `<div class="tpl-block">
    <div class="lvl-head"><b>Templates</b><span class="sp"></span>${hasDefault ? '<button class="btn" data-a="clrDef">Clear tool default</button>' : ''}</div>
    <div class="tpl-save"><input type="text" data-a="tplName" placeholder="Template name" aria-label="Template name"><button class="btn" data-a="tplSave">Save current style</button></div>
    <div class="tpl-list">${list.length ? list.map(t => `<div class="tpl-row" data-id="${t.id}"><button class="tpl-apply" data-a="tplApply">${escapeHTML(t.name)}</button><span class="tpl-type">${escapeHTML(toolDef(t.type)?.name || t.type)}</span><button data-a="tplDel" aria-label="Delete template">${icon('trash-2', 13, 1.9)}</button></div>`).join('') : '<div class="draw-note">No templates yet. Save the current style and apply it to other drawings.</div>'}</div>
  </div>`;
}

function bindTemplates(root, item, manager, commit, rerender) {
  const name = root.querySelector('[data-a=tplName]');
  root.querySelector('[data-a=tplSave]').onclick = () => {
    const n = (name.value || '').trim();
    if (!n) return toast('Give the template a name first.', 1800);
    saveTemplate({ name: n, type: item.type, style: styleOf(item) });
    toast('Template saved', 1500);
    rerender();
  };
  root.querySelectorAll('.tpl-row').forEach(row => {
    const t = loadTemplates().find(x => x.id === +row.dataset.id);
    row.querySelector('[data-a=tplApply]').onclick = () => {
      if (!t) return;
      manager.applyTemplate(item, t.style);
      toast(`Applied ${escapeHTML(t.name)}`, 1500);
      rerender();
    };
    row.querySelector('[data-a=tplDel]').onclick = () => { deleteTemplate(row.dataset.id); rerender(); };
  });
  const clr = root.querySelector('[data-a=clrDef]');
  if (clr) clr.onclick = () => { clearToolDefault(item.type); toast('Tool default cleared', 1500); rerender(); };
  void commit;
}

function renderText(body, item, def, manager, commit) {
  body.innerHTML = `<div class="form draw-form">
    <label>Text</label><span><textarea data-f="text" rows="4" aria-label="Drawing text">${escapeHTML(item.text || '')}</textarea></span>
    <label>Size</label><input type="number" data-f="textSize" min="8" max="72" step="1" value="${item.textSize || 12}" aria-label="Text size">
    <label>Align</label><select data-f="align" aria-label="Text align">${['left', 'center', 'right'].map(a => `<option value="${a}" ${(item.align || 'left') === a ? 'selected' : ''}>${a}</option>`).join('')}</select>
  </div><div class="draw-note">${def?.text ? `This tool starts with “${escapeHTML(def.text)}”.` : 'Enter the text shown on the chart.'}</div>`;
  body.addEventListener('input', e => {
    const f = e.target.dataset.f; if (!f) return;
    item[f] = f === 'textSize' ? +e.target.value : e.target.value;
    manager.ch.invalidate();
  });
  body.addEventListener('change', () => commit());
}

function isoLocal(ms) {
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function renderCoords(body, item, manager, commit) {
  const position = ['longPosition', 'shortPosition', 'positionForecast'].includes(item.baseId || item.type);
  const label = i => position ? ['Entry', 'Target', 'Stop'][i] : `Point ${i + 1}`;
  body.innerHTML = `<div class="form draw-form coords">${item.pts.map((p, i) => `
    <label>${label(i)} · time</label><input type="datetime-local" step="1" data-i="${i}" data-c="t" value="${isoLocal(p.t)}" aria-label="${label(i)} time">
    <label>${label(i)} · price</label><input type="number" data-i="${i}" data-c="p" step="${manager.tick}" value="${p.p}" aria-label="${label(i)} price">`).join('')}
  </div><div class="draw-note">Times are in your browser's time zone. Prices snap to the symbol tick.</div>`;
  body.addEventListener('change', e => {
    const i = +e.target.dataset.i, k = e.target.dataset.c;
    if (!Number.isFinite(i) || !k) return;
    if (k === 't') { const v = Date.parse(e.target.value); if (Number.isFinite(v)) item.pts[i].t = v; }
    else item.pts[i].p = Math.round(+e.target.value / manager.tick) * manager.tick;
    commit();
  });
}

function renderVisibility(body, item, manager, commit) {
  const all = !item.tfs || !item.tfs.length;
  body.innerHTML = `<div class="form draw-form">
    <label>Show everywhere</label><span><input type="checkbox" data-a="allTf" ${all ? 'checked' : ''} aria-label="Show on every timeframe"></span>
    <label>Hidden</label><span><input type="checkbox" data-a="hidden" ${item.hidden ? 'checked' : ''} aria-label="Hide drawing"></span>
    <label>Locked</label><span><input type="checkbox" data-a="locked" ${item.locked ? 'checked' : ''} aria-label="Lock drawing"></span>
  </div>
  <div class="tf-grid ${all ? 'off' : ''}">${TFS.map(tf => `<label class="tf-chip"><input type="checkbox" data-tf="${tf}" ${all || (item.tfs || []).includes(tf) ? 'checked' : ''} ${all ? 'disabled' : ''}><span>${tfLabel(tf)}</span></label>`).join('')}</div>
  <div class="draw-note">Use “Show everywhere” for drawings that should survive every interval, or pick the intervals where they appear.</div>`;
  const grid = body.querySelector('.tf-grid');
  body.querySelector('[data-a=allTf]').onchange = e => {
    item.tfs = e.target.checked ? null : TFS.slice();
    grid.classList.toggle('off', e.target.checked);
    grid.querySelectorAll('input[data-tf]').forEach(c => { c.disabled = e.target.checked; if (e.target.checked) c.checked = true; });
    commit();
  };
  body.querySelector('[data-a=hidden]').onchange = e => { item.hidden = e.target.checked; manager.ch.invalidate(); commit(); };
  body.querySelector('[data-a=locked]').onchange = e => { item.locked = e.target.checked; commit(); };
  grid.addEventListener('change', e => {
    const tf = +e.target.dataset.tf; if (!tf) return;
    const set = new Set(item.tfs || []);
    e.target.checked ? set.add(tf) : set.delete(tf);
    item.tfs = set.size ? [...set].sort((a, b) => a - b) : [];
    manager.ch.invalidate(); commit();
  });
}
