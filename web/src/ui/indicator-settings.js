// The one settings layout for every indicator and built-in study: Inputs, Style and Visibility, with reset,
// "my default" and named templates. Edits stay in the form until the caller's action reads them.
import { icon } from '../icons.js';
import { openDialog, toast } from './popover.js';
import { TFS, escapeHTML } from '../util.js';
import { presets, cleanName, NAME_MAX } from '../data/indicator-presets.js';
import { applySnapshot, takeSnapshot } from '../chart/indicator-inputs.js';
import { normalizeTfs, supportsInterval } from '../chart/indicator-visibility.js';
import { isColorInput, toHexColor, withOpacityOf } from '../chart/theme-roles.js';
import { TABS, fieldsHTML, visibilityHTML, templateOptionsHTML, colorState, readNumber } from './settings-form.js';

let seq = 0, lastTab = 'inputs';

/**
 * Draw the settings into `host`.
 *   key        'ind:<id>' or 'study:<id>', for defaults and templates
 *   def        the definition (its `inputs`, `needs` and `intervals` drive the form)
 *   defaults() the indicator's own default inputs
 *   settings   { inputs, own, tfs } now in use, or null for a new one (starts from "my default")
 *   actions    [{ id, label, primary, disabled, run(settings) }]; `run` gets the form's settings
 */
export function mountSettings(host, { key, def, defaults, settings, actions }) {
  const px = 'set' + ++seq, title = def.title || def.id;
  const fresh = snapshot => {
    const d = defaults();
    return { ...applySnapshot(def, d, snapshot, snapshot && settings ? settings.inputs : d), tfs: normalizeTfs(snapshot?.tfs) };
  };
  let state = settings ? { inputs: settings.inputs, own: settings.own || {}, tfs: normalizeTfs(settings.tfs) } : fresh(presets.defaultFor(key));
  let tab = settings ? lastTab : 'inputs';

  host.innerHTML = `<form class="settings" novalidate>
    <div class="seg set-tabs" role="tablist" aria-label="${escapeHTML(title)} settings">${TABS.map(([id, label]) => `<button type="button" role="tab" id="${px}-t-${id}" data-tab="${id}" aria-controls="${px}-p-${id}">${label}</button>`).join('')}</div>
    <div class="set-body">${TABS.map(([id]) => `<div role="tabpanel" id="${px}-p-${id}" data-panel="${id}" aria-labelledby="${px}-t-${id}"></div>`).join('')}</div>
    <div class="set-presets">
      <label for="${px}-tpl">Template</label><select id="${px}-tpl" data-tpl></select>
      <button type="button" class="btn" data-a="tpl-new" aria-expanded="false">Save as template</button>
      <button type="button" class="btn" data-a="tpl-del" disabled>Delete</button>
      <div class="set-name" hidden><label for="${px}-name">Template name</label><input id="${px}-name" type="text" maxlength="${NAME_MAX}" autocomplete="off">
        <button type="button" class="btn" data-a="tpl-save">Save</button><button type="button" class="btn" data-a="tpl-cancel">Cancel</button></div>
    </div>
    <div class="dlg-foot set-foot"><button type="button" class="btn" data-a="reset">Reset to defaults</button><button type="button" class="btn" data-a="mine">Save as my default</button><span class="sp"></span>${actions.map(a => `<button type="${a.primary ? 'submit' : 'button'}" class="btn${a.primary ? ' primary' : ''}" data-run="${a.id}"${a.disabled ? ' disabled' : ''}>${escapeHTML(a.label)}</button>`).join('')}</div>
    <div class="sr-only" role="status"></div>
  </form>`;
  const form = host.querySelector('form'), $ = s => form.querySelector(s), $$ = s => [...form.querySelectorAll(s)];
  const say = text => { $('[role=status]').textContent = text; toast(escapeHTML(text), 1800); };
  const inputOf = name => def.inputs.find(i => i.name === name);

  // ---- form <-> settings
  function draw() {
    const data = { ...state, defaults: defaults() };
    $('[data-panel=inputs]').innerHTML = fieldsHTML(def, 'inputs', data, px + '-i');
    $('[data-panel=style]').innerHTML = fieldsHTML(def, 'style', data, px + '-s');
    $('[data-panel=visibility]').innerHTML = visibilityHTML(def, state.tfs, px + '-v');
  }
  function read() {
    const inputs = { ...state.inputs }, own = {};
    for (const i of def.inputs || []) {
      if (isColorInput(i)) {
        const chosen = $$('.color-field').filter(f => f.dataset.n === i.name).map(f => f.dataset.own ?? null);
        if (chosen.some(c => c != null)) own[i.name] = i.type === 'color' ? chosen[0] : chosen;
        continue;
      }
      const el = $$('input[data-n], select[data-n]').find(e => e.dataset.n === i.name); if (!el) continue;
      if (i.type === 'boolean') inputs[i.name] = el.checked;
      else if (i.type !== 'number') inputs[i.name] = el.value;
      else if (el.value !== el.dataset.start) inputs[i.name] = readNumber(i, el.value, state.inputs[i.name]); // untouched stays exact
    }
    const picked = $$('[data-tf]').filter(c => c.checked).map(c => +c.dataset.tf);
    // every usable interval ticked is the same as "all"
    const all = $('[data-all-tf]').checked || picked.length === TFS.filter(tf => supportsInterval(def, tf)).length;
    return { inputs, own, tfs: all ? null : normalizeTfs(picked) };
  }
  function valid() {
    const bad = !$('[data-all-tf]').checked && !$$('[data-tf]').some(c => c.checked);
    $('[data-tf-error]').hidden = !bad;
    if (bad) { showTab('visibility'); $('[data-all-tf]').focus(); }
    return !bad;
  }

  // ---- tabs
  function showTab(id, focus) {
    tab = lastTab = id;
    for (const b of $$('[data-tab]')) {
      const on = b.dataset.tab === id;
      b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1;
      b.toggleAttribute('data-autofocus', on);
      if (on && focus) b.focus();
    }
    for (const p of $$('[data-panel]')) p.hidden = p.dataset.panel !== id;
  }
  $('.set-tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) showTab(b.dataset.tab); });
  $('.set-tabs').addEventListener('keydown', e => {
    const ids = TABS.map(t => t[0]), at = ids.indexOf(tab);
    const to = { ArrowRight: (at + 1) % ids.length, ArrowLeft: (at + ids.length - 1) % ids.length, Home: 0, End: ids.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault(); showTab(ids[to], true);
  });

  // ---- fields
  function setColor(f, own) {
    if (own == null) delete f.dataset.own; else f.dataset.own = own;
    if (own == null) f.querySelector('input').value = toHexColor(f.dataset.default);
    f.querySelector('.color-state').textContent = colorState(own, f.dataset.default);
    f.querySelector('[data-color-reset]').hidden = own == null;
  }
  form.addEventListener('input', e => {
    const f = e.target.closest('.color-field');
    if (f) setColor(f, withOpacityOf(e.target.value, f.dataset.own ?? f.dataset.default));
  });
  form.addEventListener('change', e => {
    const i = e.target.type === 'number' && inputOf(e.target.dataset.n);
    if (i && e.target.value !== e.target.dataset.start) e.target.value = readNumber(i, e.target.value, state.inputs[i.name]); // show what will be used
    if (e.target.matches('[data-all-tf]')) $('.set-intervals').hidden = e.target.checked;
    if (e.target.matches('[data-all-tf], [data-tf]')) $('[data-tf-error]').hidden = true;
  });
  form.addEventListener('click', e => {
    const b = e.target.closest('[data-color-reset]'); if (!b) return;
    const f = b.closest('.color-field'); setColor(f, null); f.querySelector('input').focus();
  });

  // ---- defaults and templates
  const nameBox = $('.set-name'), nameEl = $('.set-name input'), tpl = $('[data-tpl]');
  let templates = [];
  function drawTemplates(selected = '') {
    templates = presets.templates(key);
    tpl.innerHTML = templateOptionsHTML(templates, !!presets.defaultFor(key));
    const at = templates.findIndex(t => t.name.toLowerCase() === selected.toLowerCase());
    tpl.value = at >= 0 ? 't' + at : '';
    $('[data-a=tpl-del]').disabled = !tpl.value;
  }
  const picked = () => (tpl.value.startsWith('t') ? templates[+tpl.value.slice(1)] : null);
  const load = snapshot => { state = fresh(snapshot); draw(); };
  tpl.onchange = () => {
    $('[data-a=tpl-del]').disabled = !tpl.value;
    if (tpl.value) load(picked() || presets.defaultFor(key));
  };
  const label = () => { const n = cleanName(nameEl.value).toLowerCase(); $('[data-a=tpl-save]').textContent = templates.some(t => t.name.toLowerCase() === n) ? 'Replace' : 'Save'; };
  const naming = on => {
    nameBox.hidden = !on; $('[data-a=tpl-new]').setAttribute('aria-expanded', String(on));
    if (on) { nameEl.value = picked()?.name || ''; label(); nameEl.focus(); nameEl.select(); } else $('[data-a=tpl-new]').focus();
  };
  nameEl.oninput = label;
  const snapshot = () => { const s = read(); return takeSnapshot(def, s.inputs, s.own, s.tfs); };
  const FAILED = 'This browser could not store it.';
  const act = {
    reset() { load(null); tpl.value = ''; $('[data-a=tpl-del]').disabled = true; say('Default settings loaded.'); },
    mine() {
      if (!valid()) return;
      const ok = presets.saveDefault(key, snapshot());
      drawTemplates(picked()?.name); say(ok ? `Saved. ${title} will start with these settings.` : FAILED);
    },
    'tpl-new'() { naming(nameBox.hidden); },
    'tpl-cancel'() { naming(false); },
    'tpl-save'() {
      if (!valid()) return;
      const name = cleanName(nameEl.value), result = presets.saveTemplate(key, name, snapshot());
      if (result === 'unnamed') { say('Give the template a name first.'); nameEl.focus(); return; }
      if (result === 'failed') return say(FAILED);
      drawTemplates(name); naming(false); say(`Template “${name}” ${result}.`);
    },
    'tpl-del'() {
      const t = picked(), ok = t ? presets.deleteTemplate(key, t.name) : presets.clearDefault(key);
      drawTemplates(); tpl.focus(); say(!ok ? FAILED : t ? `Template “${t.name}” deleted.` : 'My default deleted.');
    },
  };
  form.addEventListener('click', e => { const b = e.target.closest('[data-a]'); if (b) act[b.dataset.a](); });
  nameEl.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); act['tpl-save'](); } });
  // the first Escape closes the name box, the next one the dialog
  form.addEventListener('dialog-escape', e => { if (!nameBox.hidden) { e.preventDefault(); naming(false); } });

  // ---- actions
  const run = a => { if (a && !a.disabled && (!a.primary || valid())) a.run(read()); };
  form.addEventListener('submit', e => { e.preventDefault(); run(actions.find(a => a.primary)); });
  form.addEventListener('click', e => { const b = e.target.closest('button[type=button][data-run]'); if (b) run(actions.find(a => a.id === b.dataset.run)); });

  draw(); drawTemplates(); showTab(tab);
}

/** The settings in their own dialog, for something already on the chart. */
export function openSettings({ title, meta, returnFocus, apply, ...options }) {
  return openDialog((d, close) => {
    d.classList.add('card', 'set-dialog');
    d.setAttribute('aria-label', title + ' settings');
    d.innerHTML = `<div class="dlg-head"><span>${escapeHTML(title)}</span><small>${escapeHTML(meta || '')}</small><span class="sp"></span><button type="button" aria-label="Close">${icon('x', 16, 1.8)}</button></div><div class="set-host"></div>`;
    d.querySelector('.dlg-head button').onclick = close;
    mountSettings(d.querySelector('.set-host'), {
      ...options,
      actions: [{ id: 'cancel', label: 'Cancel', run: close }, { id: 'apply', label: 'Apply', primary: true, run: s => { apply(s); close(); } }],
    });
  }, { width: 600, returnFocus });
}
