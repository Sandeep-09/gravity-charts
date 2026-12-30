// The one settings layout for every indicator and built-in study: Inputs, Style and Visibility, with reset,
// "my default" and named templates. Edits stay in the form until the caller's action reads them.
import { mountHeatScale } from '../chart/heatmap/controls.js';
import { icon } from '../icons.js';
import { openDialog, toast } from './popover.js';
import { TFS, escapeHTML } from '../util.js';
import { presets, cleanName, NAME_MAX } from '../data/indicator-presets.js';
import { applySnapshot, takeSnapshot, textMaxLength, symbolMaxLength, validateText, validateSymbol } from '../chart/indicator-inputs.js';
import { normalizeTfs, supportsInterval } from '../chart/indicator-visibility.js';
import { isColorInput, toHexColor, withOpacityOf } from '../chart/theme-roles.js';
import { TABS, tabOf, fieldsHTML, visibilityHTML, templateOptionsHTML, colorState, readNumber } from './settings-form.js';

let seq = 0, lastTab = 'inputs';
const MAX_SUGGESTIONS = 50;
const isExtraInput = i => i?.type === 'text' || i?.type === 'symbol';
const optAttr = (name, v) => (v == null ? '' : ` ${name}="${escapeHTML(String(v))}"`);

/**
 * Filter, validate and deduplicate caller-provided symbol suggestions for `query`.
 * Accepts strings or `{ symbol | value, label | name }` objects; invalid or overlong symbols are dropped.
 */
export function resolveSuggestions(input, source, query = '') {
  const max = symbolMaxLength(input);
  const q = typeof query === 'string' ? query.trim().toUpperCase() : '';
  const picked = input?.suggestions !== undefined ? input.suggestions
    : typeof source === 'function' || Array.isArray(source) ? source
    : source && typeof source === 'object' ? source[input?.name] : [];
  let list = [];
  if (typeof picked === 'function') {
    try { list = picked(q, input); } catch { list = []; }
  } else if (Array.isArray(picked)) {
    list = picked;
  }
  if (!Array.isArray(list)) return [];
  const seen = new Set(), prefix = [], contains = [];
  for (const item of list) {
    const rawVal = typeof item === 'string' ? item : item && typeof item === 'object' ? (item.symbol ?? item.value) : null;
    if (typeof rawVal !== 'string') continue;
    const checked = validateSymbol({ maxLength: max, required: true }, rawVal);
    if (!checked.ok || seen.has(checked.value)) continue;
    seen.add(checked.value);
    const rawLabel = item && typeof item === 'object' ? (item.label ?? item.name ?? '') : '';
    const label = typeof rawLabel === 'string' ? rawLabel : '';
    if (!q || checked.value.startsWith(q)) prefix.push({ value: checked.value, label });
    else if (checked.value.includes(q) || label.toUpperCase().includes(q)) contains.push({ value: checked.value, label });
  }
  return [...prefix, ...contains].slice(0, MAX_SUGGESTIONS);
}

/** Inner HTML for a `text` or `symbol` field wrapper (every interpolated value is escaped). */
export function extraFieldHTML(i, value, id) {
  const safeId = escapeHTML(id), safeName = escapeHTML(i.name), label = i.label || i.name;
  const raw = value == null ? '' : String(value), escapedVal = escapeHTML(raw);
  const max = i.type === 'symbol' ? symbolMaxLength(i) : textMaxLength(i);
  const placeholder = optAttr('placeholder', i.placeholder);
  if (i.type === 'symbol') {
    return `<input id="${safeId}" type="text" data-n="${safeName}" data-kind="symbol" data-start="${escapedVal}" value="${escapedVal}" maxlength="${max}" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${safeId}-list" autocomplete="off" spellcheck="false" autocapitalize="characters"${placeholder}>` +
      `<ul id="${safeId}-list" role="listbox" aria-label="${escapeHTML(label)} suggestions" hidden style="position:absolute;left:0;right:0;top:calc(100% + 4px);z-index:20;margin:0;padding:4px;list-style:none;max-height:180px;overflow-y:auto;background:var(--popover);border:1px solid var(--border-3);border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.35)"></ul>` +
      `<div id="${safeId}-err" class="set-error" data-err="${safeName}" role="alert" hidden style="margin:4px 0 0;font-size:11.5px;line-height:1.35"></div>`;
  }
  return `<input id="${safeId}" type="text" data-n="${safeName}" data-kind="text" data-start="${escapedVal}" value="${escapedVal}" maxlength="${max}" autocomplete="off"${placeholder}>` +
    `<div id="${safeId}-err" class="set-error" data-err="${safeName}" role="alert" hidden style="margin:4px 0 0;font-size:11.5px;line-height:1.35"></div>`;
}

/** Escaped listbox option markup for symbol suggestions. */
export function suggestionItemsHTML(items, inputId, active = -1) {
  const safeId = escapeHTML(inputId);
  return items.map((opt, idx) => {
    const on = idx === active;
    return `<li id="${safeId}-opt-${idx}" role="option" aria-selected="${on ? 'true' : 'false'}" data-sym="${escapeHTML(opt.value)}" style="padding:6px 8px;border-radius:6px;cursor:pointer;font-size:12.5px;color:var(--text);display:flex;justify-content:space-between;gap:8px;${on ? 'background:var(--active);' : ''}"><span>${escapeHTML(opt.value)}</span>${opt.label ? `<span style="color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHTML(opt.label)}</span>` : ''}</li>`;
  }).join('');
}

/**
 * Draw the settings into `host`.
 *   key         'ind:<id>' or 'study:<id>', for defaults and templates
 *   def         the definition (its `inputs`, `needs` and `intervals` drive the form)
 *   defaults()  the indicator's own default inputs
 *   settings    { inputs, own, tfs } now in use, or null for a new one (starts from "my default")
 *   actions     [{ id, label, primary, disabled, run(settings) }]; `run` gets the form's settings
 *   suggestions optional symbol suggestions: array, `{ [inputName]: array }`, or `(query, input) => array`
 */
export function mountSettings(host, { key, def, defaults, settings, actions, suggestions, heatLayer }) {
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
  const doc = host.ownerDocument || document;
  const say = text => { $('[role=status]').textContent = text; toast(escapeHTML(text), 1800); };
  const inputOf = name => (def.inputs || []).find(i => i.name === name);
  const fieldWidgets = new Map();

  // ---- text & symbol helpers
  const activeWidget = target => {
    const wrap = target?.closest?.('.set-field-wrap');
    if (!wrap) return null;
    for (const st of fieldWidgets.values()) if (st.wrap === wrap) return st;
    return null;
  };
  function setFieldError(st, error) {
    if (!st?.err) return;
    if (error) {
      st.err.textContent = error;
      st.err.hidden = false;
      st.el.setAttribute('aria-invalid', 'true');
      st.el.setAttribute('aria-describedby', st.err.id);
    } else {
      st.err.textContent = '';
      st.err.hidden = true;
      st.el.removeAttribute('aria-invalid');
      st.el.removeAttribute('aria-describedby');
    }
  }
  function validateField(st, { live = false } = {}) {
    const rule = live ? { ...st.i, required: false } : st.i;
    const res = st.i.type === 'symbol' ? validateSymbol(rule, st.el.value) : validateText(rule, st.el.value);
    setFieldError(st, res.ok ? '' : res.error);
    return res;
  }
  function closeList(st) {
    if (!st?.list || st.list.hidden) return;
    st.list.hidden = true;
    st.list.innerHTML = '';
    st.items = [];
    st.active = -1;
    st.el.setAttribute('aria-expanded', 'false');
    st.el.removeAttribute('aria-activedescendant');
  }
  function renderList(st, active = -1) {
    if (!st?.list) return;
    const items = resolveSuggestions(st.i, suggestions, st.el.value);
    st.items = items;
    if (!items.length) { closeList(st); return; }
    st.active = active >= 0 && active < items.length ? active : -1;
    st.list.innerHTML = suggestionItemsHTML(items, st.el.id, st.active);
    st.list.hidden = false;
    st.el.setAttribute('aria-expanded', 'true');
    if (st.active >= 0) {
      st.el.setAttribute('aria-activedescendant', `${st.el.id}-opt-${st.active}`);
      st.list.querySelectorAll('li')[st.active]?.scrollIntoView?.({ block: 'nearest' });
    } else {
      st.el.removeAttribute('aria-activedescendant');
    }
  }
  function pickSuggestion(st, value) {
    const res = validateSymbol(st.i, value);
    if (!res.ok) return;
    st.el.value = res.value;
    setFieldError(st, '');
    closeList(st);
  }
  function enhanceExtraFields(panel) {
    const extras = (def.inputs || []).filter(isExtraInput);
    if (!extras.length) return;
    for (const ph of [...panel.querySelectorAll('input[type="number"][data-n]')]) {
      const i = extras.find(x => x.name === ph.dataset.n);
      if (!i) continue;
      const wrap = doc.createElement('div');
      wrap.className = 'set-field-wrap';
      wrap.style.cssText = 'position:relative;min-width:0';
      wrap.innerHTML = extraFieldHTML(i, state.inputs[i.name], ph.id);
      ph.replaceWith(wrap);
      const el = wrap.querySelector('input');
      const err = wrap.querySelector('[data-err]');
      const list = i.type === 'symbol' ? wrap.querySelector('[role="listbox"]') : null;
      fieldWidgets.set(i.name, { i, wrap, el, list, err, items: [], active: -1 });
    }
  }

  // ---- form <-> settings
  function draw() {
    fieldWidgets.clear();
    const rawInputs = { ...state.inputs };
    const cleanDef = (def.inputs || []).some(isExtraInput)
      ? { ...def, inputs: def.inputs.map(i => (isExtraInput(i) ? { ...i, min: undefined, max: undefined } : i)) }
      : def;
    for (const i of def.inputs || []) if (isExtraInput(i)) rawInputs[i.name] = '';
    const data = { ...state, inputs: rawInputs, defaults: defaults() };
    const inputsPanel = $('[data-panel=inputs]'), stylePanel = $('[data-panel=style]');
    inputsPanel.innerHTML = fieldsHTML(cleanDef, 'inputs', data, px + '-i');
    stylePanel.innerHTML = fieldsHTML(cleanDef, 'style', data, px + '-s');
    enhanceExtraFields(inputsPanel);
    enhanceExtraFields(stylePanel);
    $('[data-panel=visibility]').innerHTML = visibilityHTML(def, state.tfs, px + '-v');
    if (heatLayer) mountHeatScale(form, heatLayer);
  }
  function read() {
    const inputs = { ...state.inputs }, own = {};
    for (const i of def.inputs || []) {
      if (isColorInput(i)) {
        const chosen = $$('.color-field').filter(f => f.dataset.n === i.name).map(f => f.dataset.own ?? null);
        if (chosen.some(c => c != null)) own[i.name] = i.type === 'color' ? chosen[0] : chosen;
        continue;
      }
      const widget = fieldWidgets.get(i.name);
      if (widget) {
        inputs[i.name] = i.type === 'symbol' ? validateSymbol(i, widget.el.value).value : widget.el.value;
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
    let firstBad = null;
    for (const i of def.inputs || []) {
      if (!isExtraInput(i)) continue;
      const st = fieldWidgets.get(i.name);
      if (!st) continue;
      const res = validateField(st, { live: false });
      if (res.ok && i.type === 'symbol') st.el.value = res.value;
      if (!res.ok && !firstBad) firstBad = st;
    }
    if (firstBad) {
      closeList(firstBad);
      showTab(tabOf(firstBad.i));
      firstBad.el.focus();
      return false;
    }
    const bad = !$('[data-all-tf]').checked && !$$('[data-tf]').some(c => c.checked);
    $('[data-tf-error]').hidden = !bad;
    if (bad) { showTab('visibility'); $('[data-all-tf]').focus(); }
    return !bad;
  }

  // ---- tabs
  function showTab(id, focus) {
    for (const st of fieldWidgets.values()) closeList(st);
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
    if (f) { setColor(f, withOpacityOf(e.target.value, f.dataset.own ?? f.dataset.default)); return; }
    const st = activeWidget(e.target);
    if (!st) return;
    if (st.i.type === 'symbol') {
      const before = st.el.value, upper = before.toUpperCase();
      if (upper !== before) {
        const start = st.el.selectionStart, end = st.el.selectionEnd;
        st.el.value = upper;
        if (upper.length === before.length && typeof start === 'number' && typeof end === 'number' && typeof st.el.setSelectionRange === 'function') {
          st.el.setSelectionRange(start, end);
        }
      }
      validateField(st, { live: true });
      renderList(st);
    } else {
      validateField(st, { live: true });
    }
  });
  form.addEventListener('change', e => {
    const st = activeWidget(e.target);
    if (st) {
      const res = validateField(st, { live: false });
      if (st.i.type === 'symbol' && res.ok) st.el.value = res.value;
      return;
    }
    const i = e.target.type === 'number' && inputOf(e.target.dataset.n);
    if (i && e.target.value !== e.target.dataset.start) e.target.value = readNumber(i, e.target.value, state.inputs[i.name]); // show what will be used
    if (e.target.matches('[data-all-tf]')) $('.set-intervals').hidden = e.target.checked;
    if (e.target.matches('[data-all-tf], [data-tf]')) $('[data-tf-error]').hidden = true;
  });
  form.addEventListener('keydown', e => {
    const st = activeWidget(e.target);
    if (!st?.list || e.target !== st.el) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (st.list.hidden) renderList(st, 0);
      else if (st.items.length) renderList(st, (st.active + 1) % st.items.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (st.list.hidden) {
        const items = resolveSuggestions(st.i, suggestions, st.el.value);
        if (items.length) renderList(st, items.length - 1);
      } else if (st.items.length) {
        renderList(st, st.active <= 0 ? st.items.length - 1 : st.active - 1);
      }
    } else if (e.key === 'Enter' && !st.list.hidden && st.active >= 0 && st.items[st.active]) {
      e.preventDefault();
      pickSuggestion(st, st.items[st.active].value);
    } else if (e.key === 'Escape' && !st.list.hidden) {
      e.preventDefault();
      e.stopPropagation();
      closeList(st);
    } else if (e.key === 'Tab') {
      closeList(st);
    }
  });
  form.addEventListener('focusout', e => {
    const st = activeWidget(e.target);
    if (!st) return;
    if (!st.wrap.contains(e.relatedTarget)) {
      closeList(st);
      if (st.el.value !== '' || st.i.required || !st.err.hidden) validateField(st, { live: false });
    }
  });
  form.addEventListener('mousedown', e => {
    const opt = e.target.closest?.('li[data-sym]');
    if (!opt) return;
    const st = activeWidget(opt);
    if (!st) return;
    e.preventDefault();
    pickSuggestion(st, opt.dataset.sym);
  });
  form.addEventListener('click', e => {
    const opt = e.target.closest?.('li[data-sym]');
    if (opt) {
      const st = activeWidget(opt);
      if (st && !st.list.hidden) pickSuggestion(st, opt.dataset.sym);
      return;
    }
    if (e.target.matches?.('input[data-kind="symbol"]')) {
      const st = activeWidget(e.target);
      if (st?.list?.hidden) renderList(st);
      return;
    }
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
  // the first Escape closes an open suggestion list or the name box, the next one the dialog
  form.addEventListener('dialog-escape', e => {
    const st = activeWidget(e.target);
    if (st?.list && !st.list.hidden) { e.preventDefault(); closeList(st); return; }
    if (!nameBox.hidden) { e.preventDefault(); naming(false); }
  });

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
