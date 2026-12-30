// Theme Studio / Editor with live Canvas 2D preview, WCAG AA & CVD contrast audit,
// saved custom theme management, and per-chart colour overrides.
import { icon } from '../../icons.js';
import { escapeHTML } from '../../util.js';
import { openDialog, toast } from '../popover.js';
import {
  applyTheme,
  previewTheme,
  listThemes,
  getThemeDefinition,
  activeThemeId,
} from '../../chart/theme.js';
import {
  BUILTIN_THEMES,
  BUILTIN_BY_ID,
  EDITABLE_FIELDS,
  PER_CHART_FIELDS,
  extractEditableValues,
} from './palettes.js';
import {
  themeStore,
  THEME_NAME_MAX,
  cleanThemeName,
  isCustomThemeId,
  sanitizeOverrides,
  sanitizeChartColors,
  resolveCustomTheme,
} from './store.js';
import { resolveChartTokens } from './per-chart.js';
import {
  auditThemeContrast,
  assessCVD,
  contrastRatio,
  normalizeHex,
  rgbToHex,
} from './color-math.js';
import { renderThemePreview, themeCardSwatchHTML } from './preview.js';

let seq = 0;

export const EDITOR_TABS = Object.freeze([
  ['gallery', 'Themes'],
  ['customize', 'Custom'],
  ['chart', 'This Chart'],
]);

export const GALLERY_FILTERS = Object.freeze([
  ['all', 'All'],
  ['dark', 'Dark'],
  ['light', 'Light'],
  ['cvd', 'Colour-blind safe'],
  ['saved', 'Saved'],
]);

export const VISION_MODES = Object.freeze([
  ['normal', 'Normal'],
  ['protanopia', 'Protan'],
  ['deuteranopia', 'Deutan'],
  ['tritanopia', 'Tritan'],
]);

/** Filter a theme list by gallery filter key ('all' | 'dark' | 'light' | 'cvd' | 'saved'). */
export function filterThemes(themes, filter) {
  if (filter === 'dark') return themes.filter(t => t.mode === 'dark');
  if (filter === 'light') return themes.filter(t => t.mode === 'light');
  if (filter === 'cvd') return themes.filter(t => t.colorBlindSafe || assessCVD(t.canvas.up, t.canvas.down).distinguishable);
  if (filter === 'saved') return themes.filter(t => !t.builtIn);
  return themes;
}

/** Pure HTML builder for a single theme gallery card (all user strings escaped). */
export function themeCardHTML(def, selectedId) {
  const sel = def.id === selectedId;
  const cvdSafe = def.colorBlindSafe || assessCVD(def.canvas.up, def.canvas.down).distinguishable;
  const badges = [
    `<span class="th-badge">${def.mode === 'light' ? 'Light' : 'Dark'}</span>`,
    def.isDefault ? '<span class="th-badge th-badge-def">Default</span>' : '',
    cvdSafe ? '<span class="th-badge th-badge-cvd" title="Up/down colours stay distinguishable across protanopia, deuteranopia, and tritanopia">CVD-safe</span>' : '',
    def.highContrast ? '<span class="th-badge">High contrast</span>' : '',
    !def.builtIn ? '<span class="th-badge th-badge-saved">Saved</span>' : '',
  ].filter(Boolean).join('');

  return `<div class="th-card${sel ? ' selected' : ''}" role="radio" aria-checked="${sel}" tabindex="${sel ? '0' : '-1'}" data-theme-id="${escapeHTML(def.id)}">
    <div class="th-card-thumb">${themeCardSwatchHTML(def)}</div>
    <div class="th-card-info">
      <div class="th-card-top">
        <span class="th-card-name">${escapeHTML(def.label)}</span>
        ${sel ? `<span class="th-card-chk" aria-hidden="true">${icon('check', 13, 2.2)}</span>` : ''}
      </div>
      <div class="th-card-badges">${badges}</div>
      <div class="th-card-desc">${escapeHTML(def.description || '')}</div>
      <div class="th-card-acts">
        <button type="button" class="link-btn" data-card-act="customize" data-id="${escapeHTML(def.id)}">${def.builtIn ? 'Customize' : 'Edit'}</button>
        ${!def.builtIn ? `<button type="button" class="link-btn th-danger-link" data-card-act="delete" data-id="${escapeHTML(def.id)}" aria-label="Delete ${escapeHTML(def.label)}">Delete</button>` : ''}
      </div>
    </div>
  </div>`;
}

/** Pure HTML builder for the live WCAG AA + CVD accessibility meter. */
export function accessibilityMeterHTML(def) {
  const c = def.canvas;
  const textRatio = contrastRatio(c.text, c.bg);
  const mutedRatio = contrastRatio(c.text2, c.bg);
  const audit = auditThemeContrast(c, def.css, { strictTags: !def.isDefault });
  const cvd = assessCVD(c.up, c.down);

  const row = (label, value, ok, okText, warnText) =>
    `<div class="th-meter-row">
      <span class="th-meter-lbl">${escapeHTML(label)}</span>
      <span class="th-meter-val num">${escapeHTML(value)}</span>
      <span class="th-pill ${ok ? 'pass' : 'warn'}">${escapeHTML(ok ? okText : warnText)}</span>
    </div>`;

  return `<div class="th-meter" aria-label="Accessibility contrast and colour-vision summary">
    ${row('Primary text (WCAG AA ≥ 4.5)', `${textRatio.toFixed(1)}:1`, textRatio >= 4.5, 'AA Pass', 'Low')}
    ${row('Muted text (WCAG AA ≥ 4.5)', `${mutedRatio.toFixed(1)}:1`, mutedRatio >= 4.5, 'AA Pass', 'Low')}
    ${row('Indicator lines min (≥ 4.5)', `${audit.minLineRatio.toFixed(1)}:1`, audit.minLineRatio >= 4.5, 'AA Pass', 'Low')}
    ${row(
      'Up/Down CVD min ΔE (P/D/T)',
      `${Math.round(cvd.protanopia)} / ${Math.round(cvd.deuteranopia)} / ${Math.round(cvd.tritanopia)}`,
      cvd.distinguishable,
      'CVD-safe',
      'Standard',
    )}
  </div>`;
}

/** Pure HTML builder for grouped custom colour fields. */
export function customizeFieldsHTML(baseValues, overrides, prefix) {
  let lastGroup = '';
  return EDITABLE_FIELDS.map(f => {
    const head = f.group !== lastGroup ? `<div class="fgroup">${escapeHTML(f.group)}</div>` : '';
    lastGroup = f.group;
    const isCustom = Object.hasOwn(overrides, f.key);
    const val = isCustom ? overrides[f.key] : baseValues[f.key];
    const hex = rgbToHex(val, '#808080');
    const id = `${prefix}-c-${f.key}`;
    return `${head}
      <label for="${id}">${escapeHTML(f.label)}</label>
      <span class="th-color-row" data-field="${escapeHTML(f.key)}">
        <input id="${id}" type="color" value="${escapeHTML(hex)}" data-picker="${escapeHTML(f.key)}" aria-label="${escapeHTML(f.label)} colour picker">
        <input type="text" class="th-hex-input num" value="${escapeHTML(hex)}" maxlength="7" data-hex="${escapeHTML(f.key)}" aria-label="${escapeHTML(f.label)} hex value">
        <button type="button" class="link-btn" data-reset-field="${escapeHTML(f.key)}"${isCustom ? '' : ' hidden'}>Reset</button>
      </span>`;
  }).join('');
}

/** Pure HTML builder for per-chart colour fields. */
export function chartFieldsHTML(effectiveCanvas, chartColors, prefix) {
  const clean = chartColors || {};
  return PER_CHART_FIELDS.map(f => {
    const isCustom = Object.hasOwn(clean, f.key);
    const hex = rgbToHex(isCustom ? clean[f.key] : effectiveCanvas[f.key], '#808080');
    const id = `${prefix}-ch-${f.key}`;
    return `<label for="${id}">${escapeHTML(f.label)}</label>
      <span class="th-color-row" data-chart-field="${escapeHTML(f.key)}">
        <input id="${id}" type="color" value="${escapeHTML(hex)}" data-ch-picker="${escapeHTML(f.key)}" aria-label="Chart ${escapeHTML(f.label)} colour picker">
        <input type="text" class="th-hex-input num" value="${escapeHTML(hex)}" maxlength="7" data-ch-hex="${escapeHTML(f.key)}" aria-label="Chart ${escapeHTML(f.label)} hex value">
        <span class="th-state">${isCustom ? 'Chart' : 'Theme'}</span>
        <button type="button" class="link-btn" data-ch-reset="${escapeHTML(f.key)}"${isCustom ? '' : ' hidden'}>Reset</button>
      </span>`;
  }).join('');
}

/**
 * Mount the full Theme Editor into `host`.
 * Options:
 *   initialTab        'gallery' | 'customize' | 'chart'
 *   activeTheme       starting theme ID (defaults to activeThemeId())
 *   charts            optional array of { id, label, colors } for per-chart styling
 *   activeChartIndex  starting index in `charts` (default 0)
 *   store             ThemeStore instance (default themeStore)
 *   liveRoot          documentElement to preview on when livePreview is enabled
 *   onPreview(info)   called on every live preview update ({ themeId, def, chartIndex, chartColors })
 *   onApply(info)     called when user clicks Apply ({ themeId, chartIndex, chartColors, allChartColors })
 *   onCancel()        called when user clicks Cancel (after reverting live preview)
 */
export function mountThemeEditor(host, opts = {}) {
  const px = 'th' + ++seq;
  const storeInst = opts.store || themeStore;
  const charts = Array.isArray(opts.charts) ? opts.charts : [];
  const hasCharts = charts.length > 0;
  const tabs = hasCharts ? EDITOR_TABS : EDITOR_TABS.filter(([id]) => id !== 'chart');

  const initialThemeId = opts.activeTheme || activeThemeId();
  const initialChartColors = charts.map(c => sanitizeChartColors(c.colors));

  const state = {
    tab: opts.initialTab && tabs.some(([id]) => id === opts.initialTab) ? opts.initialTab : 'gallery',
    filter: 'all',
    selectedThemeId: initialThemeId,
    // Custom editor draft
    editingId: isCustomThemeId(initialThemeId) ? initialThemeId : null,
    draftName: isCustomThemeId(initialThemeId) ? (storeInst.get(initialThemeId)?.name || '') : '',
    draftBase: isCustomThemeId(initialThemeId) ? (storeInst.get(initialThemeId)?.base || 'dark') : (BUILTIN_BY_ID[initialThemeId] ? initialThemeId : 'dark'),
    draftMode: getThemeDefinition(initialThemeId, storeInst).mode,
    draftOverrides: isCustomThemeId(initialThemeId) ? { ...(storeInst.get(initialThemeId)?.overrides || {}) } : {},
    // Per-chart state
    chartIndex: Math.max(0, Math.min(charts.length - 1, opts.activeChartIndex || 0)),
    chartColorsBySlot: initialChartColors.map(c => (c ? { ...c } : null)),
    // Preview controls
    vision: 'normal',
    liveWorkspace: opts.liveWorkspace !== false,
    jsonMode: null, // null | 'export' | 'import'
  };

  host.innerHTML = `<div class="th-editor">
    <div class="th-main">
      <div class="seg th-tabs" role="tablist" aria-label="Theme editor sections">
        ${tabs.map(([id, label]) => `<button type="button" role="tab" id="${px}-t-${id}" data-tab="${id}" aria-controls="${px}-p-${id}">${escapeHTML(label)}</button>`).join('')}
      </div>
      <div class="th-panels">
        <div role="tabpanel" id="${px}-p-gallery" data-panel="gallery" aria-labelledby="${px}-t-gallery"></div>
        <div role="tabpanel" id="${px}-p-customize" data-panel="customize" aria-labelledby="${px}-t-customize"></div>
        ${hasCharts ? `<div role="tabpanel" id="${px}-p-chart" data-panel="chart" aria-labelledby="${px}-t-chart"></div>` : ''}
      </div>
    </div>
    <aside class="th-preview-col" aria-label="Live theme preview">
      <div class="th-preview-head">
        <span class="th-preview-title" data-preview-title></span>
        <label class="th-live-toggle">
          <input type="checkbox" data-live-ws${state.liveWorkspace ? ' checked' : ''}>
          <span>Live workspace</span>
        </label>
      </div>
      <div class="th-canvas-wrap">
        <canvas class="th-preview-canvas" width="360" height="220" aria-label="Live candlestick chart theme preview"></canvas>
      </div>
      <div class="th-vision-bar" role="radiogroup" aria-label="Colour-vision simulation">
        <span class="th-vision-lbl">Vision</span>
        <div class="th-vision-pills">
          ${VISION_MODES.map(([id, label]) => `<button type="button" role="radio" aria-checked="${id === state.vision}" data-vision="${id}" class="th-vpill${id === state.vision ? ' active' : ''}">${escapeHTML(label)}</button>`).join('')}
        </div>
      </div>
      <div class="th-meter-host"></div>
    </aside>
    <div class="th-foot dlg-foot">
      <span class="th-status-inline" data-inline-msg></span>
      <span class="sp"></span>
      <button type="button" class="btn" data-act="cancel">Cancel</button>
      <button type="button" class="btn primary" data-act="apply">Apply</button>
    </div>
    <div class="sr-only" role="status" aria-live="polite" data-sr-status></div>
  </div>`;

  const rootEl = host.querySelector('.th-editor');
  const $ = s => rootEl.querySelector(s);
  const $$ = s => [...rootEl.querySelectorAll(s)];
  const canvas = $('.th-preview-canvas');

  const announce = (msg, showToast = false) => {
    $('[data-sr-status]').textContent = msg;
    $('[data-inline-msg]').textContent = msg;
    if (showToast && typeof document !== 'undefined') toast(escapeHTML(msg), 2200);
  };

  function currentDraftDef() {
    return resolveCustomTheme({
      id: state.editingId || '__draft',
      name: cleanThemeName(state.draftName) || 'Unsaved Custom Theme',
      base: state.draftBase,
      mode: state.draftMode,
      overrides: state.draftOverrides,
    });
  }

  function currentPreviewTarget() {
    if (state.tab === 'customize') {
      const def = currentDraftDef();
      return {
        label: def.label,
        def,
        tokens: def.canvas,
        workspaceDef: def,
        chartColors: state.chartColorsBySlot[state.chartIndex] || null,
      };
    }
    if (state.tab === 'chart' && hasCharts) {
      const chartColors = state.chartColorsBySlot[state.chartIndex];
      const resolved = resolveChartTokens(chartColors, state.selectedThemeId);
      const slotLabel = charts[state.chartIndex]?.label || `Chart ${state.chartIndex + 1}`;
      return {
        label: `${slotLabel} · ${getThemeDefinition(resolved.themeId, storeInst).label}`,
        def: {
          ...getThemeDefinition(resolved.themeId, storeInst),
          canvas: resolved.canvas,
          css: resolved.css,
          mode: resolved.mode,
          isDefault: false,
        },
        tokens: resolved.canvas,
        workspaceDef: getThemeDefinition(state.selectedThemeId, storeInst),
        chartColors,
      };
    }
    const def = getThemeDefinition(state.selectedThemeId, storeInst);
    return {
      label: def.label,
      def,
      tokens: def.canvas,
      workspaceDef: def,
      chartColors: hasCharts ? state.chartColorsBySlot[state.chartIndex] : null,
    };
  }

  function loadDraftFrom(themeId) {
    const saved = storeInst.get(themeId);
    if (saved) {
      state.editingId = saved.id;
      state.draftName = saved.name;
      state.draftBase = saved.base;
      state.draftMode = saved.mode;
      state.draftOverrides = { ...saved.overrides };
    } else {
      const built = BUILTIN_BY_ID[themeId] || BUILTIN_BY_ID.dark;
      state.editingId = null;
      state.draftName = `${built.label} Custom`;
      state.draftBase = built.id;
      state.draftMode = built.mode;
      state.draftOverrides = {};
    }
  }

  function updatePreview() {
    const target = currentPreviewTarget();
    $('[data-preview-title]').textContent = target.label;
    renderThemePreview(canvas, target.tokens, {
      cvd: state.vision,
      label: state.tab === 'chart' && hasCharts ? (charts[state.chartIndex]?.label || 'CHART') : target.label,
    });
    $('.th-meter-host').innerHTML = accessibilityMeterHTML(target.def);

    if (state.liveWorkspace) {
      if (state.tab === 'customize') {
        previewTheme(target.workspaceDef, opts.liveRoot ?? globalThis.document?.documentElement, storeInst);
      } else {
        previewTheme(state.selectedThemeId, opts.liveRoot ?? globalThis.document?.documentElement, storeInst);
      }
      opts.onPreview?.({
        themeId: state.tab === 'customize' ? (state.editingId || state.selectedThemeId) : state.selectedThemeId,
        def: target.workspaceDef,
        chartIndex: state.chartIndex,
        chartColors: state.chartColorsBySlot[state.chartIndex] || null,
        allChartColors: state.chartColorsBySlot.map(c => (c ? { ...c } : null)),
      });
    }
  }

  function renderGallery() {
    const all = listThemes(storeInst);
    const filtered = filterThemes(all, state.filter);
    $('[data-panel=gallery]').innerHTML = `
      <div class="th-filters" role="group" aria-label="Filter themes">
        ${GALLERY_FILTERS.map(([id, label]) => `<button type="button" class="th-fchip${id === state.filter ? ' active' : ''}" data-filter="${id}" aria-pressed="${id === state.filter}">${escapeHTML(label)}</button>`).join('')}
      </div>
      <div class="th-grid" role="radiogroup" aria-label="Available themes">
        ${filtered.length
          ? filtered.map(def => themeCardHTML(def, state.selectedThemeId)).join('')
          : `<p class="th-empty">${state.filter === 'saved' ? 'No saved custom themes yet. Open the Custom tab or click Customize on any theme to create one.' : 'No themes match this filter.'}</p>`}
      </div>`;
  }

  function renderCustomize() {
    const baseDef = BUILTIN_BY_ID[state.draftBase] || BUILTIN_BY_ID.dark;
    const baseValues = extractEditableValues(baseDef);
    const editingSaved = state.editingId ? storeInst.get(state.editingId) : null;
    const jsonText = state.jsonMode === 'export'
      ? storeInst.exportTheme({
          name: state.draftName || 'Custom Theme',
          base: state.draftBase,
          mode: state.draftMode,
          overrides: state.draftOverrides,
        }) || ''
      : '';

    $('[data-panel=customize]').innerHTML = `
      <div class="th-cust-top">
        <div class="th-cust-row">
          <label for="${px}-name">Theme name</label>
          <input id="${px}-name" type="text" maxlength="${THEME_NAME_MAX}" value="${escapeHTML(state.draftName)}" placeholder="e.g. Night Desk Blue" data-draft-name autocomplete="off">
        </div>
        <div class="th-cust-row th-cust-meta">
          <div>
            <label for="${px}-base">Start from</label>
            <select id="${px}-base" data-draft-base>
              ${BUILTIN_THEMES.map(t => `<option value="${escapeHTML(t.id)}"${t.id === state.draftBase ? ' selected' : ''}>${escapeHTML(t.label)} (${t.mode})</option>`).join('')}
            </select>
          </div>
          <div>
            <label for="${px}-mode">Mode</label>
            <select id="${px}-mode" data-draft-mode>
              <option value="dark"${state.draftMode === 'dark' ? ' selected' : ''}>Dark</option>
              <option value="light"${state.draftMode === 'light' ? ' selected' : ''}>Light</option>
            </select>
          </div>
        </div>
        <div class="th-cust-bar">
          <button type="button" class="btn primary" data-cust-act="save">${editingSaved ? 'Save changes' : 'Save theme'}</button>
          ${editingSaved ? '<button type="button" class="btn" data-cust-act="save-as">Save as copy</button>' : ''}
          <button type="button" class="btn" data-cust-act="reset-all"${Object.keys(state.draftOverrides).length ? '' : ' disabled'}>Reset edits</button>
          <span class="sp"></span>
          <button type="button" class="link-btn" data-cust-act="export">Export JSON</button>
          <button type="button" class="link-btn" data-cust-act="import">Import JSON</button>
        </div>
        ${state.jsonMode ? `<div class="th-json-box">
          <label for="${px}-json">${state.jsonMode === 'export' ? 'Theme JSON (copy to share or back up)' : 'Paste Gravity theme JSON'}</label>
          <textarea id="${px}-json" rows="5" data-json-text${state.jsonMode === 'export' ? ' readonly' : ''}>${escapeHTML(jsonText)}</textarea>
          <div class="th-json-acts">
            ${state.jsonMode === 'import' ? '<button type="button" class="btn primary" data-cust-act="import-apply">Import theme</button>' : ''}
            <button type="button" class="btn" data-cust-act="json-close">Close</button>
          </div>
        </div>` : ''}
      </div>
      <div class="form th-color-form">${customizeFieldsHTML(baseValues, state.draftOverrides, px)}</div>`;
  }

  function renderChartPanel() {
    if (!hasCharts) return;
    const slot = charts[state.chartIndex];
    const current = state.chartColorsBySlot[state.chartIndex] || {};
    const resolved = resolveChartTokens(current, state.selectedThemeId);
    const themes = listThemes(storeInst);
    const hasAny = !!sanitizeChartColors(current);

    $('[data-panel=chart]').innerHTML = `
      <div class="th-chart-top">
        ${charts.length > 1 ? `<div class="th-cust-row">
          <label for="${px}-slot">Chart slot</label>
          <select id="${px}-slot" data-chart-slot>
            ${charts.map((c, idx) => `<option value="${idx}"${idx === state.chartIndex ? ' selected' : ''}>${escapeHTML(c.label || `Chart ${idx + 1}`)}</option>`).join('')}
          </select>
        </div>` : `<div class="th-chart-heading">${escapeHTML(slot?.label || 'Active Chart')}</div>`}
        <div class="th-cust-row">
          <label for="${px}-ch-theme">Chart theme</label>
          <select id="${px}-ch-theme" data-ch-theme>
            <option value="">Follow workspace (${escapeHTML(getThemeDefinition(state.selectedThemeId, storeInst).label)})</option>
            ${themes.map(t => `<option value="${escapeHTML(t.id)}"${current.theme === t.id ? ' selected' : ''}>${escapeHTML(t.label)} (${t.mode}${t.builtIn ? '' : ', saved'})</option>`).join('')}
          </select>
        </div>
        <div class="th-cust-bar">
          <span class="th-hint">Overrides apply only to this chart pane and its legend.</span>
          <span class="sp"></span>
          <button type="button" class="btn" data-ch-act="reset-all"${hasAny ? '' : ' disabled'}>Reset this chart</button>
        </div>
      </div>
      <div class="form th-color-form">${chartFieldsHTML(resolved.canvas, current, px)}</div>`;
  }

  function showTab(id, focus = false) {
    state.tab = id;
    for (const b of $$('[data-tab]')) {
      const on = b.dataset.tab === id;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      b.toggleAttribute('data-autofocus', on);
      if (on && focus) b.focus();
    }
    for (const p of $$('[data-panel]')) p.hidden = p.dataset.panel !== id;
    if (id === 'gallery') renderGallery();
    else if (id === 'customize') renderCustomize();
    else if (id === 'chart') renderChartPanel();
    updatePreview();
  }

  function revertWorkspace() {
    applyTheme(initialThemeId, opts.liveRoot ?? globalThis.document?.documentElement, storeInst);
    opts.onPreview?.({
      themeId: initialThemeId,
      def: getThemeDefinition(initialThemeId, storeInst),
      chartIndex: state.chartIndex,
      chartColors: initialChartColors[state.chartIndex] ? { ...initialChartColors[state.chartIndex] } : null,
      allChartColors: initialChartColors.map(c => (c ? { ...c } : null)),
      reverted: true,
    });
  }

  // ---- Tab keyboard navigation (ArrowLeft / ArrowRight / Home / End)
  $('.th-tabs').addEventListener('click', e => {
    const b = e.target.closest('[data-tab]');
    if (b) showTab(b.dataset.tab);
  });
  $('.th-tabs').addEventListener('keydown', e => {
    const ids = tabs.map(t => t[0]);
    const at = ids.indexOf(state.tab);
    const to = {
      ArrowRight: (at + 1) % ids.length,
      ArrowLeft: (at + ids.length - 1) % ids.length,
      Home: 0,
      End: ids.length - 1,
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    showTab(ids[to], true);
  });

  // ---- Vision simulation switcher & live workspace checkbox
  $('.th-vision-bar').addEventListener('click', e => {
    const b = e.target.closest('[data-vision]');
    if (!b) return;
    state.vision = b.dataset.vision;
    for (const p of $$('[data-vision]')) {
      const on = p.dataset.vision === state.vision;
      p.classList.toggle('active', on);
      p.setAttribute('aria-checked', String(on));
    }
    updatePreview();
  });
  $('[data-live-ws]').addEventListener('change', e => {
    state.liveWorkspace = e.target.checked;
    if (state.liveWorkspace) updatePreview();
    else revertWorkspace();
  });

  // ---- Delegated interactions inside panels
  rootEl.addEventListener('click', e => {
    const filterBtn = e.target.closest('[data-filter]');
    if (filterBtn) {
      state.filter = filterBtn.dataset.filter;
      renderGallery();
      return;
    }

    const cardAct = e.target.closest('[data-card-act]');
    if (cardAct) {
      e.stopPropagation();
      const id = cardAct.dataset.id;
      if (cardAct.dataset.cardAct === 'customize') {
        loadDraftFrom(id);
        showTab('customize', true);
      } else if (cardAct.dataset.cardAct === 'delete') {
        const entry = storeInst.get(id);
        if (entry && storeInst.remove(id)) {
          if (state.selectedThemeId === id) state.selectedThemeId = entry.base || 'dark';
          if (state.editingId === id) state.editingId = null;
          renderGallery();
          updatePreview();
          announce(`Deleted theme “${entry.name}”.`, true);
        }
      }
      return;
    }

    const card = e.target.closest('.th-card[data-theme-id]');
    if (card) {
      state.selectedThemeId = card.dataset.themeId;
      renderGallery();
      updatePreview();
      const next = rootEl.querySelector(`.th-card[data-theme-id="${CSS?.escape ? CSS.escape(state.selectedThemeId) : state.selectedThemeId}"]`);
      next?.focus?.();
      return;
    }

    const resetField = e.target.closest('[data-reset-field]');
    if (resetField) {
      const k = resetField.dataset.resetField;
      delete state.draftOverrides[k];
      renderCustomize();
      updatePreview();
      return;
    }

    const custAct = e.target.closest('[data-cust-act]');
    if (custAct) {
      const action = custAct.dataset.custAct;
      if (action === 'save' || action === 'save-as') {
        const res = storeInst.save({
          id: action === 'save-as' ? null : state.editingId,
          name: state.draftName,
          base: state.draftBase,
          mode: state.draftMode,
          overrides: state.draftOverrides,
        });
        if (res.status === 'unnamed') {
          announce('Enter a theme name before saving.');
          $('[data-draft-name]')?.focus();
          return;
        }
        if (!res.ok) {
          announce('Could not save theme in browser storage.');
          return;
        }
        state.editingId = res.theme.id;
        state.draftName = res.theme.name;
        state.selectedThemeId = res.theme.id;
        renderCustomize();
        updatePreview();
        announce(`Theme “${res.theme.name}” ${res.status}.`, true);
      } else if (action === 'reset-all') {
        state.draftOverrides = {};
        renderCustomize();
        updatePreview();
        announce('Custom colour edits reset to base theme.');
      } else if (action === 'export') {
        state.jsonMode = state.jsonMode === 'export' ? null : 'export';
        renderCustomize();
      } else if (action === 'import') {
        state.jsonMode = state.jsonMode === 'import' ? null : 'import';
        renderCustomize();
        $('[data-json-text]')?.focus();
      } else if (action === 'json-close') {
        state.jsonMode = null;
        renderCustomize();
      } else if (action === 'import-apply') {
        const raw = $('[data-json-text]')?.value || '';
        const res = storeInst.importTheme(raw);
        if (!res.ok) {
          announce(res.status === 'invalid-json' ? 'Invalid JSON syntax.' : 'JSON must use format "gravity-theme" with a name.');
          return;
        }
        state.jsonMode = null;
        loadDraftFrom(res.theme.id);
        state.selectedThemeId = res.theme.id;
        renderCustomize();
        updatePreview();
        announce(`Imported theme “${res.theme.name}”.`, true);
      }
      return;
    }

    const chReset = e.target.closest('[data-ch-reset]');
    if (chReset) {
      const cur = { ...(state.chartColorsBySlot[state.chartIndex] || {}) };
      delete cur[chReset.dataset.chReset];
      state.chartColorsBySlot[state.chartIndex] = sanitizeChartColors(cur);
      renderChartPanel();
      updatePreview();
      return;
    }

    const chAct = e.target.closest('[data-ch-act]');
    if (chAct && chAct.dataset.chAct === 'reset-all') {
      state.chartColorsBySlot[state.chartIndex] = null;
      renderChartPanel();
      updatePreview();
      announce('Chart colours reset to workspace theme.');
      return;
    }

    const footAct = e.target.closest('[data-act]');
    if (footAct) {
      if (footAct.dataset.act === 'cancel') {
        revertWorkspace();
        opts.onCancel?.();
      } else if (footAct.dataset.act === 'apply') {
        // If user edited unsaved colours on Customize tab, save/keep cleanly or apply selectedThemeId
        let finalId = state.selectedThemeId;
        if (state.tab === 'customize' && Object.keys(state.draftOverrides).length > 0 && !state.editingId) {
          const autoName = cleanThemeName(state.draftName) || `${BUILTIN_BY_ID[state.draftBase]?.label || 'Custom'} Custom`;
          const saved = storeInst.save({
            name: autoName,
            base: state.draftBase,
            mode: state.draftMode,
            overrides: state.draftOverrides,
          });
          if (saved.ok) {
            state.editingId = saved.theme.id;
            finalId = saved.theme.id;
          }
        } else if (state.tab === 'customize' && state.editingId) {
          const saved = storeInst.save({
            id: state.editingId,
            name: state.draftName || storeInst.get(state.editingId)?.name || 'Custom Theme',
            base: state.draftBase,
            mode: state.draftMode,
            overrides: state.draftOverrides,
          });
          if (saved.ok) finalId = saved.theme.id;
        }
        state.selectedThemeId = finalId;
        const applied = applyTheme(finalId, opts.liveRoot ?? globalThis.document?.documentElement, storeInst);
        opts.onApply?.({
          themeId: applied,
          chartIndex: state.chartIndex,
          chartColors: state.chartColorsBySlot[state.chartIndex] ? { ...state.chartColorsBySlot[state.chartIndex] } : null,
          allChartColors: state.chartColorsBySlot.map(c => (c ? { ...c } : null)),
        });
      }
    }
  });

  // ---- Keyboard navigation inside Gallery radio grid
  rootEl.addEventListener('keydown', e => {
    const card = e.target.closest('.th-card[data-theme-id]');
    if (!card) return;
    const cards = $$('.th-card[data-theme-id]');
    const idx = cards.indexOf(card);
    if (idx < 0) return;
    let next = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (idx + 1) % cards.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (idx - 1 + cards.length) % cards.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = cards.length - 1;
    else if (e.key === ' ' || e.key === 'Enter') {
      if (e.target === card) {
        e.preventDefault();
        state.selectedThemeId = card.dataset.themeId;
        renderGallery();
        updatePreview();
      }
      return;
    }
    if (next >= 0) {
      e.preventDefault();
      state.selectedThemeId = cards[next].dataset.themeId;
      renderGallery();
      updatePreview();
      const target = rootEl.querySelector(`.th-card[data-theme-id="${CSS?.escape ? CSS.escape(state.selectedThemeId) : state.selectedThemeId}"]`);
      target?.focus?.();
    }
  });

  // ---- Input / change handlers for Custom & Per-chart controls
  rootEl.addEventListener('input', e => {
    const t = e.target;
    if (t.matches('[data-draft-name]')) {
      state.draftName = t.value;
      return;
    }
    if (t.matches('[data-picker]')) {
      const k = t.dataset.picker;
      const hex = normalizeHex(t.value);
      if (!hex) return;
      state.draftOverrides[k] = hex;
      const row = t.closest('.th-color-row');
      if (row) {
        const hexInp = row.querySelector('[data-hex]');
        if (hexInp) hexInp.value = hex;
        const resetBtn = row.querySelector('[data-reset-field]');
        if (resetBtn) resetBtn.hidden = false;
      }
      const resetAll = $('[data-cust-act=reset-all]');
      if (resetAll) resetAll.disabled = false;
      updatePreview();
      return;
    }
    if (t.matches('[data-hex]')) {
      const k = t.dataset.hex;
      const hex = normalizeHex(t.value);
      if (!hex) return;
      state.draftOverrides[k] = hex;
      const row = t.closest('.th-color-row');
      if (row) {
        const picker = row.querySelector('[data-picker]');
        if (picker) picker.value = hex;
        const resetBtn = row.querySelector('[data-reset-field]');
        if (resetBtn) resetBtn.hidden = false;
      }
      const resetAll = $('[data-cust-act=reset-all]');
      if (resetAll) resetAll.disabled = false;
      updatePreview();
      return;
    }
    if (t.matches('[data-ch-picker]')) {
      const k = t.dataset.chPicker;
      const hex = normalizeHex(t.value);
      if (!hex) return;
      const next = { ...(state.chartColorsBySlot[state.chartIndex] || {}), [k]: hex };
      state.chartColorsBySlot[state.chartIndex] = sanitizeChartColors(next);
      const row = t.closest('.th-color-row');
      if (row) {
        const hexInp = row.querySelector('[data-ch-hex]');
        if (hexInp) hexInp.value = hex;
        const st = row.querySelector('.th-state');
        if (st) st.textContent = 'Chart';
        const rb = row.querySelector('[data-ch-reset]');
        if (rb) rb.hidden = false;
      }
      const resetAll = $('[data-ch-act=reset-all]');
      if (resetAll) resetAll.disabled = false;
      updatePreview();
      return;
    }
    if (t.matches('[data-ch-hex]')) {
      const k = t.dataset.chHex;
      const hex = normalizeHex(t.value);
      if (!hex) return;
      const next = { ...(state.chartColorsBySlot[state.chartIndex] || {}), [k]: hex };
      state.chartColorsBySlot[state.chartIndex] = sanitizeChartColors(next);
      const row = t.closest('.th-color-row');
      if (row) {
        const picker = row.querySelector('[data-ch-picker]');
        if (picker) picker.value = hex;
        const st = row.querySelector('.th-state');
        if (st) st.textContent = 'Chart';
        const rb = row.querySelector('[data-ch-reset]');
        if (rb) rb.hidden = false;
      }
      const resetAll = $('[data-ch-act=reset-all]');
      if (resetAll) resetAll.disabled = false;
      updatePreview();
    }
  });

  rootEl.addEventListener('change', e => {
    const t = e.target;
    if (t.matches('[data-draft-base]')) {
      state.draftBase = t.value;
      state.draftMode = BUILTIN_BY_ID[t.value]?.mode || 'dark';
      renderCustomize();
      updatePreview();
    } else if (t.matches('[data-draft-mode]')) {
      state.draftMode = t.value === 'light' ? 'light' : 'dark';
      updatePreview();
    } else if (t.matches('[data-chart-slot]')) {
      state.chartIndex = Number(t.value) || 0;
      renderChartPanel();
      updatePreview();
    } else if (t.matches('[data-ch-theme]')) {
      const cur = { ...(state.chartColorsBySlot[state.chartIndex] || {}) };
      if (t.value) cur.theme = t.value;
      else delete cur.theme;
      state.chartColorsBySlot[state.chartIndex] = sanitizeChartColors(cur);
      renderChartPanel();
      updatePreview();
    }
  });

  // First Escape closes open JSON drawer; second Escape cancels and reverts workspace preview
  rootEl.addEventListener('dialog-escape', e => {
    if (state.jsonMode) {
      e.preventDefault();
      state.jsonMode = null;
      renderCustomize();
      return;
    }
    revertWorkspace();
  });

  showTab(state.tab);

  return {
    getState: () => structuredClone(state),
    revert: revertWorkspace,
    showTab,
  };
}

/** Open the Theme Studio inside Gravity's shared modal dialog. */
export function openThemeEditor(opts = {}) {
  let committed = false;
  let controller = null;
  return openDialog((d, close) => {
    d.classList.add('card', 'th-dialog');
    d.setAttribute('aria-label', 'Themes and chart colours');
    d.innerHTML = `<div class="dlg-head">
      <span>Themes &amp; Colours</span>
      <span class="sp"></span>
      <button type="button" aria-label="Close theme editor">${icon('x', 16, 1.8)}</button>
    </div>
    <div class="th-host"></div>`;
    d.querySelector('.dlg-head button').onclick = () => {
      if (!committed) controller?.revert();
      close();
    };
    controller = mountThemeEditor(d.querySelector('.th-host'), {
      ...opts,
      onCancel: () => {
        opts.onCancel?.();
        close();
      },
      onApply: info => {
        committed = true;
        opts.onApply?.(info);
        close();
      },
    });
  }, {
    width: 920,
    returnFocus: opts.returnFocus,
    onClose: () => {
      if (!committed) controller?.revert();
    },
  });
}
