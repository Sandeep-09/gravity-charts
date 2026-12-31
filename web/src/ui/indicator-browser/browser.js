// Indicator browser: live/illustrative preview, favourites, local plain-word synonym search,
// multi-indicator & per-indicator templates, and short how-to-use guides.
import { icon } from '../../icons.js';
import { escapeHTML } from '../../util.js';
import { openDialog } from '../popover.js';
import { mountSettings } from '../indicator-settings.js';
import { presets as defaultPresets, NAME_MAX } from '../../data/indicator-presets.js';
import { INDICATORS, defaultInputs as libraryDefaultInputs } from '../../indicators/index.js';
import { OF_INDICATORS } from '../../chart/of-indicators.js';
import { STUDIES, studyDefaults, studyTitle } from '../../chart/studies.js';
import { packInputs } from '../../chart/indicator-inputs.js';

const DEFAULT_MAX_INDICATORS = 10; // matches MAX_INDICATORS in chart/indicators.js without pulling hub.js into Node tests
const isOrderFlow = def => !!def && def.group === 'Order Flow';
import { getGuide } from './guides.js';
import { searchIndicators } from './synonyms.js';
import {
  IndicatorFavourites,
  IndicatorTemplates,
  checkIndicatorAvailability,
  entryKey,
} from './state.js';
import { renderIndicatorPreview } from './preview.js';

/** Build the unified catalogue of built-in order-flow studies and library indicators. */
export function buildIndicatorCatalog({ indicators = null, studies = STUDIES, symbol = null } = {}) {
  const libDefs = indicators || { ...INDICATORS, ...OF_INDICATORS };
  const root = symbol && typeof symbol === 'object' ? (symbol.root || symbol.symbol || '') : String(symbol || '');
  const list = [];

  for (const st of studies || []) {
    list.push({
      ...st,
      key: entryKey(st.id, true),
      isStudy: true,
      group: 'Order Flow',
      title: root ? studyTitle(st, root) : st.title,
      slotFree: true,
    });
  }
  for (const def of Object.values(libDefs)) {
    if (!def || !def.id) continue;
    list.push({
      ...def,
      key: entryKey(def.id, false),
      isStudy: false,
      group: def.group || 'Other',
      slotFree: isOrderFlow(def),
    });
  }
  return list;
}

/** Render the 4-part how-to-use guide as safe HTML. */
export function guideHTML(guide) {
  if (!guide) return '<div class="ib-guide-empty">No guide available for this indicator.</div>';
  const rows = [
    ['What it shows', guide.shows],
    ['How to read it', guide.howToRead],
    ['Data needed', guide.dataNeeds],
    ['Limits', guide.limits],
  ];
  return `<div class="ib-guide">
    <div class="ib-guide-head">${icon('book-open', 14, 1.7)}<span>How to use</span></div>
    <dl class="ib-guide-list">
      ${rows.map(([label, text]) => `<div class="ib-guide-item"><dt>${escapeHTML(label)}</dt><dd>${escapeHTML(text || '—')}</dd></div>`).join('')}
    </dl>
  </div>`;
}

/** Render one indicator row for the browser list as safe HTML. */
export function indicatorRowHTML(entry, {
  selected = false,
  favourite = false,
  activeCount = 0,
  availability = { available: true, mode: 'exact', badge: '', reason: '' },
  matchReason = '',
  slotsFull = false,
  index = 0,
} = {}) {
  const canAdd = availability.available && (entry.slotFree || !slotsFull);
  const addDisabledReason = !availability.available
    ? availability.reason
    : (!entry.slotFree && slotsFull ? `Up to ${DEFAULT_MAX_INDICATORS} non-order-flow indicators per chart.` : '');

  const badges = [];
  if (entry.isStudy) badges.push('<span class="ib-pill built-in">Built-in</span>');
  if (availability.mode === 'estimate') badges.push('<span class="ib-pill estimate">Estimate</span>');
  if (!availability.available) badges.push('<span class="ib-pill unavailable">Unavailable</span>');
  if (matchReason) badges.push(`<span class="ib-pill match">${escapeHTML(matchReason)}</span>`);

  const actionBtn = activeCount > 0
    ? `<button type="button" class="ib-act-btn outline" data-ib-rm="${escapeHTML(entry.key)}" aria-label="Remove ${escapeHTML(entry.title)}">Remove</button>`
    : `<button type="button" class="ib-act-btn" data-ib-add="${escapeHTML(entry.key)}" aria-label="Add ${escapeHTML(entry.title)}"${canAdd ? '' : ` disabled title="${escapeHTML(addDisabledReason)}"`}>Add</button>`;

  return `<div class="ib-row${selected ? ' selected' : ''}${availability.available ? '' : ' is-unavailable'}" role="option" aria-selected="${selected}" data-ib-row="${escapeHTML(entry.key)}" data-idx="${index}">
    <button type="button" class="ib-star${favourite ? ' on' : ''}" data-ib-fav="${escapeHTML(entry.key)}" aria-pressed="${favourite}" aria-label="${favourite ? 'Remove from favourites' : 'Add to favourites'}">${icon('star', 14, 1.7)}</button>
    <div class="ib-row-main">
      <div class="ib-row-title">${escapeHTML(entry.title)}${badges.join('')}</div>
      <div class="ib-row-meta">${escapeHTML(entry.group)} · ${entry.position === 'pane' ? 'Own pane' : 'On price'} · ${entry.slotFree ? 'free' : '1 slot'}${!availability.available ? ` · <span class="ib-meta-warn">${escapeHTML(availability.reason)}</span>` : ''}</div>
    </div>
    <div class="ib-row-action">${actionBtn}</div>
  </div>`;
}

/** Render a multi-indicator template card as safe HTML. */
export function templateCardHTML(tpl, catalogByKey, symbolMeta) {
  const chips = [];
  let unavailableCount = 0;
  for (const s of tpl.studies || []) {
    const entry = catalogByKey.get(entryKey(s.id, true));
    const avail = entry ? checkIndicatorAvailability(entry, symbolMeta) : { available: false };
    if (!avail.available) unavailableCount++;
    chips.push(`<span class="ib-tpl-chip${avail.available ? '' : ' off'}">${escapeHTML(entry ? entry.title : s.id)}</span>`);
  }
  for (const i of tpl.indicators || []) {
    const entry = catalogByKey.get(entryKey(i.id, false));
    const avail = entry ? checkIndicatorAvailability(entry, symbolMeta) : { available: false };
    if (!avail.available) unavailableCount++;
    chips.push(`<span class="ib-tpl-chip${avail.available ? '' : ' off'}">${escapeHTML(entry ? entry.title : i.id)}</span>`);
  }
  const totalCount = (tpl.studies?.length || 0) + (tpl.indicators?.length || 0);
  const allUnavailable = totalCount > 0 && unavailableCount === totalCount;
  return `<div class="ib-tpl-card" data-tpl-id="${escapeHTML(tpl.id)}">
    <div class="ib-tpl-head">
      <div>
        <div class="ib-tpl-name">${escapeHTML(tpl.name)}${tpl.builtin ? '<span class="ib-pill">Starter</span>' : ''}</div>
        ${tpl.description ? `<div class="ib-tpl-desc">${escapeHTML(tpl.description)}</div>` : ''}
      </div>
      <div class="ib-tpl-acts">
        <button type="button" class="ib-act-btn" data-tpl-apply="${escapeHTML(tpl.id)}"${allUnavailable ? ' disabled title="None of the indicators in this template are available on this symbol."' : ''}>Apply</button>
        ${tpl.builtin ? '' : `<button type="button" class="ib-icon-btn" data-tpl-del="${escapeHTML(tpl.name)}" aria-label="Delete template ${escapeHTML(tpl.name)}">${icon('trash-2', 14, 1.7)}</button>`}
      </div>
    </div>
    <div class="ib-tpl-chips">${chips.join('')}</div>
    ${unavailableCount > 0 ? `<div class="ib-tpl-note">${unavailableCount} of ${totalCount} item${totalCount === 1 ? '' : 's'} unavailable for this symbol and will be skipped.</div>` : ''}
  </div>`;
}

/**
 * Mount the full Indicator Browser inside `host`.
 *
 * Options:
 * - indicators: registry map (defaults to INDICATORS + OF_INDICATORS)
 * - studies: built-in studies array (defaults to STUDIES)
 * - symbolMeta: current symbol metadata ({ symbol, root, exchange, kind, provider, volumeAvailable })
 * - getChartContext(): optional { bars, tick, symbol, trades, chartTf } for live preview
 * - getActiveState(): returns { indicators: [{ id, uid?, inputs?, tfs? }], studies: [id], counted: number }
 * - onAdd(entry, settings?): add indicator or study to chart
 * - onRemove(entry): remove indicator or study from chart
 * - onApplyTemplate(template, { availableIndicators, availableStudies, skipped }): apply multi-indicator template
 * - favourites: IndicatorFavourites instance
 * - templates: IndicatorTemplates instance
 * - presets: IndicatorPresets instance
 * - onClose(): close callback
 */
export function mountIndicatorBrowser(host, options = {}) {
  const favourites = options.favourites || new IndicatorFavourites();
  const templates = options.templates || new IndicatorTemplates();
  const presets = options.presets || defaultPresets;
  const maxSlots = options.maxSlots ?? DEFAULT_MAX_INDICATORS;

  let symbol = options.symbolMeta || null;
  let catalog = buildIndicatorCatalog({ indicators: options.indicators, studies: options.studies, symbol });
  let catalogByKey = new Map(catalog.map(e => [e.key, e]));

  let tab = options.initialTab || 'All';
  let query = options.initialQuery || '';
  let selectedKey = catalog[0]?.key || null;
  let settingsMode = false;
  let visibleEntries = [];
  let statusText = '';

  const groups = () => {
    const set = new Set(catalog.map(e => e.group));
    const ordered = ['Order Flow', ...[...set].filter(g => g !== 'Order Flow')];
    return ['All', 'Favourites', 'Templates', ...ordered];
  };

  const getActive = () => {
    const raw = typeof options.getActiveState === 'function' ? options.getActiveState() : null;
    const inds = Array.isArray(raw?.indicators) ? raw.indicators : [];
    const studs = Array.isArray(raw?.studies) ? raw.studies : [];
    const counted = Number.isFinite(raw?.counted)
      ? raw.counted
      : inds.filter(i => !isOrderFlow(catalogByKey.get(entryKey(i.id, false)))).length;
    return { indicators: inds, studies: studs, counted };
  };

  const activeCountOf = (entry, active) => {
    if (entry.isStudy) return active.studies.includes(entry.id) ? 1 : 0;
    return active.indicators.filter(i => i.id === entry.id).length;
  };

  const defaultsFor = entry => {
    if (entry.isStudy) {
      const root = symbol?.root || symbol?.symbol || '';
      return studyDefaults(entry.id, root);
    }
    if (INDICATORS[entry.id]) return libraryDefaultInputs(entry.id);
    return Object.fromEntries((entry.inputs || []).map(i => [i.name, i.default]));
  };

  host.innerHTML = `<div class="ib-root">
    <div class="ib-header">
      <label class="ib-search-box">
        ${icon('search', 17, 1.8)}
        <input type="text" class="ib-search-input" value="${escapeHTML(query)}"
          placeholder="Search indicators or plain words (e.g. overbought, whales, support, trend strength)…"
          aria-label="Search indicators" data-autofocus>
        <button type="button" class="ib-clear-search hidden" data-ib-clear aria-label="Clear search">${icon('x', 13, 2)}</button>
      </label>
      <div class="ib-slots" data-ib-slots></div>
      ${options.onClose ? `<button type="button" class="ib-icon-btn" data-ib-close aria-label="Close">${icon('x', 16, 1.8)}</button>` : ''}
    </div>
    <div class="ib-tabs" role="tablist" aria-label="Indicator categories" data-ib-tabs></div>
    <div class="ib-body" data-ib-body>
      <div class="ib-list-pane" role="listbox" aria-label="Indicators" data-ib-list></div>
      <div class="ib-detail-pane" data-ib-detail></div>
    </div>
    <div class="ib-templates-pane hidden" data-ib-templates></div>
    <div class="ib-footer">
      <div class="ib-hints">
        <span><kbd>↑</kbd><kbd>↓</kbd> Browse</span>
        <span><kbd>↵</kbd> Add / remove</span>
        <span><kbd>Esc</kbd> Close</span>
      </div>
      <div class="ib-status" role="status" aria-live="polite" data-ib-status></div>
    </div>
  </div>`;

  const searchInput = host.querySelector('.ib-search-input');
  const clearSearchBtn = host.querySelector('[data-ib-clear]');
  const slotsEl = host.querySelector('[data-ib-slots]');
  const tabsEl = host.querySelector('[data-ib-tabs]');
  const bodyEl = host.querySelector('[data-ib-body]');
  const listEl = host.querySelector('[data-ib-list]');
  const detailEl = host.querySelector('[data-ib-detail]');
  const templatesEl = host.querySelector('[data-ib-templates]');
  const statusEl = host.querySelector('[data-ib-status]');

  const announce = msg => {
    statusText = msg;
    statusEl.textContent = msg;
  };

  const renderTabs = () => {
    const favCount = favourites.list().filter(k => catalogByKey.has(k)).length;
    const tplCount = templates.all().length;
    tabsEl.innerHTML = groups().map(g => {
      const badge = g === 'Favourites' && favCount > 0 ? `<span class="ib-tab-cnt">${favCount}</span>`
        : g === 'Templates' ? `<span class="ib-tab-cnt">${tplCount}</span>` : '';
      return `<button type="button" role="tab" class="ib-tab${tab === g ? ' active' : ''}" aria-selected="${tab === g}" data-ib-tab="${escapeHTML(g)}">${escapeHTML(g)}${badge}</button>`;
    }).join('');
  };

  const renderSlots = active => {
    slotsEl.innerHTML = `${icon('layers', 13, 1.7)}<span><b>${active.counted}</b> / ${maxSlots}</span>`;
  };

  const renderDetail = active => {
    const entry = catalogByKey.get(selectedKey);
    if (!entry) {
      detailEl.innerHTML = '<div class="ib-empty-detail">Select an indicator to preview it and read its guide.</div>';
      return;
    }

    const avail = checkIndicatorAvailability(entry, symbol);
    const fav = favourites.has(entry.key);
    const count = activeCountOf(entry, active);
    const slotsFull = active.counted >= maxSlots;
    const canAdd = avail.available && (entry.slotFree || !slotsFull);
    const guide = getGuide(entry.id, { isStudy: entry.isStudy });
    const indTemplates = presets.templates(entry.key);

    if (settingsMode) {
      detailEl.innerHTML = `<div class="ib-detail-scroll">
        <div class="ib-detail-top">
          <button type="button" class="ib-back-btn" data-ib-settings-back>${icon('chevron-left', 14, 2)} Back to guide</button>
          <span class="ib-detail-sub">${escapeHTML(entry.title)}</span>
        </div>
        <div class="ib-settings-host"></div>
      </div>`;
      detailEl.querySelector('[data-ib-settings-back]').onclick = () => { settingsMode = false; renderDetail(getActive()); };
      mountSettings(detailEl.querySelector('.ib-settings-host'), {
        key: entry.key,
        def: entry,
        defaults: () => defaultsFor(entry),
        settings: null,
        actions: [{
          id: 'add',
          label: 'Add with these settings',
          primary: true,
          disabled: !canAdd,
          run: v => {
            const packed = packInputs(entry, v.inputs, v.own);
            options.onAdd?.(entry, { inputs: packed, own: v.own, tfs: v.tfs });
            settingsMode = false;
            announce(`Added ${entry.title} with custom settings.`);
            render();
          },
        }],
      });
      return;
    }

    const noticeHTML = !avail.available
      ? `<div class="ib-notice warn" role="status">${escapeHTML(avail.reason)}</div>`
      : avail.mode === 'estimate'
        ? `<div class="ib-notice info" role="status"><strong>Estimate:</strong> ${escapeHTML(avail.reason)}</div>`
        : '';

    const indPresetsHTML = indTemplates.length
      ? `<div class="ib-presets-box">
          <div class="ib-presets-title">Saved templates for ${escapeHTML(entry.title)}</div>
          <div class="ib-presets-list">
            ${indTemplates.map((t, idx) => `<div class="ib-preset-row">
              <span>${escapeHTML(t.name)}</span>
              <button type="button" class="ib-act-btn sm" data-ib-add-preset="${idx}"${canAdd ? '' : ' disabled'}>Add</button>
            </div>`).join('')}
          </div>
        </div>`
      : '';

    detailEl.innerHTML = `<div class="ib-detail-scroll">
      <div class="ib-preview-wrap">
        <canvas class="ib-preview-canvas" width="320" height="136" aria-label="${escapeHTML(entry.title)} preview"></canvas>
        <div class="ib-preview-caption" data-ib-caption></div>
      </div>
      <div class="ib-detail-head">
        <div class="ib-detail-titles">
          <h3 class="ib-detail-title">${escapeHTML(entry.title)}</h3>
          <div class="ib-detail-meta">${escapeHTML(entry.group)} · ${entry.position === 'pane' ? 'Own pane' : 'On price'} · ${entry.slotFree ? 'No slot used' : 'Uses 1 slot'}${entry.isStudy ? ' · Built in' : ''}</div>
        </div>
        <div class="ib-detail-actions">
          <button type="button" class="ib-star lg${fav ? ' on' : ''}" data-ib-fav="${escapeHTML(entry.key)}" aria-pressed="${fav}" aria-label="${fav ? 'Remove from favourites' : 'Add to favourites'}">${icon('star', 15, 1.7)}</button>
          ${(entry.inputs?.length) ? `<button type="button" class="ib-act-btn outline" data-ib-configure${canAdd ? '' : ' disabled'}>Configure</button>` : ''}
          ${count > 0
            ? `<button type="button" class="ib-act-btn outline" data-ib-rm="${escapeHTML(entry.key)}">Remove</button>`
            : `<button type="button" class="ib-act-btn primary" data-ib-add="${escapeHTML(entry.key)}"${canAdd ? '' : ` disabled title="${escapeHTML(avail.reason || 'Indicator slots full')}"`}>Add to chart</button>`}
        </div>
      </div>
      ${noticeHTML}
      ${guideHTML(guide)}
      ${indPresetsHTML}
    </div>`;

    const canvas = detailEl.querySelector('.ib-preview-canvas');
    const captionEl = detailEl.querySelector('[data-ib-caption]');
    const ctxData = typeof options.getChartContext === 'function' ? options.getChartContext() : null;
    const prev = renderIndicatorPreview(canvas, entry, ctxData);
    captionEl.textContent = prev.caption;

    detailEl.querySelector('[data-ib-configure]')?.addEventListener('click', () => {
      settingsMode = true;
      renderDetail(getActive());
    });
    detailEl.querySelectorAll('[data-ib-add-preset]').forEach(btn => {
      btn.addEventListener('click', () => {
        const tpl = indTemplates[+btn.dataset.ibAddPreset];
        if (!tpl) return;
        options.onAdd?.(entry, { inputs: tpl.inputs || {}, tfs: tpl.tfs || null, templateName: tpl.name });
        announce(`Added ${entry.title} using template “${tpl.name}”.`);
        render();
      });
    });
  };

  const renderTemplatesView = active => {
    const userTpls = templates.list();
    const allTpls = templates.all();
    const currentCount = active.indicators.length + active.studies.length;

    // Collect any per-indicator presets saved across all indicators
    const singlePresets = [];
    for (const entry of catalog) {
      for (const p of presets.templates(entry.key)) {
        singlePresets.push({ entry, preset: p });
      }
    }

    templatesEl.innerHTML = `<div class="ib-tpl-view">
      <div class="ib-tpl-save-bar">
        <div class="ib-tpl-save-info">
          <div class="ib-tpl-save-title">Save current chart indicators as a template</div>
          <div class="ib-tpl-save-sub">${currentCount} active item${currentCount === 1 ? '' : 's'} on this chart</div>
        </div>
        <form class="ib-tpl-save-form" data-tpl-form>
          <input type="text" class="ib-tpl-input" maxlength="${NAME_MAX}" placeholder="Template name (e.g. Session Setup)" aria-label="New template name">
          <button type="submit" class="ib-act-btn primary"${currentCount ? '' : ' disabled'}>Save template</button>
        </form>
      </div>
      ${userTpls.length ? `<div class="ib-tpl-sec">My templates</div><div class="ib-tpl-grid">${userTpls.map(t => templateCardHTML(t, catalogByKey, symbol)).join('')}</div>` : ''}
      <div class="ib-tpl-sec">Starter templates</div>
      <div class="ib-tpl-grid">${allTpls.filter(t => t.builtin).map(t => templateCardHTML(t, catalogByKey, symbol)).join('')}</div>
      ${singlePresets.length ? `<div class="ib-tpl-sec">Saved single-indicator presets</div>
        <div class="ib-single-presets">${singlePresets.map(({ entry, preset }, idx) => {
          const avail = checkIndicatorAvailability(entry, symbol);
          return `<div class="ib-preset-row">
            <div><strong>${escapeHTML(entry.title)}</strong> · ${escapeHTML(preset.name)}</div>
            <button type="button" class="ib-act-btn sm" data-single-preset="${idx}"${avail.available ? '' : ' disabled'}>Add</button>
          </div>`;
        }).join('')}</div>` : ''}
    </div>`;

    const form = templatesEl.querySelector('[data-tpl-form]');
    form.addEventListener('submit', e => {
      e.preventDefault();
      const nameInp = form.querySelector('.ib-tpl-input');
      const cur = getActive();
      const res = templates.save(nameInp.value, {
        indicators: cur.indicators.map(i => ({ id: i.id, inputs: i.inputs, tfs: i.tfs })),
        studies: cur.studies.map(id => ({ id })),
      });
      if (res === 'unnamed') { announce('Enter a template name first.'); nameInp.focus(); return; }
      if (res === 'empty') { announce('Add at least one indicator or study before saving a template.'); return; }
      if (res === 'failed') { announce('This browser could not store the template.'); return; }
      nameInp.value = '';
      announce(`Template ${res}.`);
      render();
    });

    templatesEl.querySelectorAll('[data-tpl-apply]').forEach(btn => {
      btn.addEventListener('click', () => {
        const tpl = templates.all().find(t => t.id === btn.dataset.tplApply);
        if (!tpl) return;
        const availableIndicators = [];
        const availableStudies = [];
        const skipped = [];
        for (const item of tpl.indicators || []) {
          const entry = catalogByKey.get(entryKey(item.id, false));
          if (!entry) continue;
          const avail = checkIndicatorAvailability(entry, symbol);
          if (avail.available) availableIndicators.push({ ...item, entry });
          else skipped.push({ entry, reason: avail.reason });
        }
        for (const item of tpl.studies || []) {
          const entry = catalogByKey.get(entryKey(item.id, true));
          if (!entry) continue;
          const avail = checkIndicatorAvailability(entry, symbol);
          if (avail.available) availableStudies.push({ ...item, entry });
          else skipped.push({ entry, reason: avail.reason });
        }
        if (typeof options.onApplyTemplate === 'function') {
          options.onApplyTemplate(tpl, { availableIndicators, availableStudies, skipped });
        } else {
          for (const s of availableStudies) options.onAdd?.(s.entry, s.inputs ? { inputs: s.inputs } : null);
          for (const i of availableIndicators) options.onAdd?.(i.entry, i.inputs ? { inputs: i.inputs } : null);
        }
        announce(`Applied template “${tpl.name}”${skipped.length ? ` (${skipped.length} unavailable skipped)` : ''}.`);
        render();
      });
    });

    templatesEl.querySelectorAll('[data-tpl-del]').forEach(btn => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.tplDel;
        templates.delete(name);
        announce(`Deleted template “${name}”.`);
        render();
      });
    });

    templatesEl.querySelectorAll('[data-single-preset]').forEach(btn => {
      btn.addEventListener('click', () => {
        const rec = singlePresets[+btn.dataset.singlePreset];
        if (!rec) return;
        options.onAdd?.(rec.entry, { inputs: rec.preset.inputs || {}, tfs: rec.preset.tfs || null, templateName: rec.preset.name });
        announce(`Added ${rec.entry.title} (${rec.preset.name}).`);
        render();
      });
    });
  };

  const renderList = active => {
    const favSet = new Set(favourites.list());
    let pool = catalog;
    if (tab === 'Favourites') pool = catalog.filter(e => favSet.has(e.key));
    else if (tab !== 'All') pool = catalog.filter(e => e.group === tab);

    const hits = searchIndicators(query, pool);
    // When no search query is typed, gently float favourites to the top inside the current tab
    if (!query.trim() && tab !== 'Favourites') {
      hits.sort((a, b) => Number(favSet.has(b.entry.key)) - Number(favSet.has(a.entry.key)));
    }
    visibleEntries = hits;

    if (!visibleEntries.length) {
      selectedKey = null;
      listEl.innerHTML = `<div class="ib-empty">${tab === 'Favourites'
        ? 'No favourites yet. Click the star next to any indicator to pin it here.'
        : `No indicators matched “${escapeHTML(query.trim())}”. Try plain words like “overbought”, “whales”, “trend strength” or “order book”.`}</div>`;
      renderDetail(active);
      return;
    }

    if (!visibleEntries.some(h => h.entry.key === selectedKey)) {
      selectedKey = visibleEntries[0].entry.key;
      settingsMode = false;
    }

    const slotsFull = active.counted >= maxSlots;
    listEl.innerHTML = visibleEntries.map((hit, idx) => indicatorRowHTML(hit.entry, {
      selected: hit.entry.key === selectedKey,
      favourite: favSet.has(hit.entry.key),
      activeCount: activeCountOf(hit.entry, active),
      availability: checkIndicatorAvailability(hit.entry, symbol),
      matchReason: hit.matchReason,
      slotsFull,
      index: idx,
    })).join('');

    const selRow = listEl.querySelector('.ib-row.selected');
    selRow?.scrollIntoView?.({ block: 'nearest' });
    renderDetail(active);
  };

  const render = () => {
    const active = getActive();
    clearSearchBtn.classList.toggle('hidden', !query);
    renderTabs();
    renderSlots(active);

    const showTemplates = tab === 'Templates' && !query.trim();
    bodyEl.classList.toggle('hidden', showTemplates);
    templatesEl.classList.toggle('hidden', !showTemplates);

    if (showTemplates) {
      renderTemplatesView(active);
    } else {
      renderList(active);
    }
    if (!statusText) {
      statusEl.textContent = showTemplates
        ? `${templates.all().length} templates`
        : `${visibleEntries.length} indicator${visibleEntries.length === 1 ? '' : 's'}`;
    }
  };

  const toggleAddRemove = key => {
    const entry = catalogByKey.get(key);
    if (!entry) return;
    const active = getActive();
    if (activeCountOf(entry, active) > 0) {
      options.onRemove?.(entry);
      announce(`Removed ${entry.title}.`);
    } else {
      const avail = checkIndicatorAvailability(entry, symbol);
      if (!avail.available) { announce(avail.reason); return; }
      if (!entry.slotFree && active.counted >= maxSlots) {
        announce(`Up to ${maxSlots} non-order-flow indicators per chart.`);
        return;
      }
      options.onAdd?.(entry, null);
      announce(`Added ${entry.title}.`);
    }
    render();
  };

  const handleRowActions = e => {
    const favBtn = e.target.closest('[data-ib-fav]');
    if (favBtn) {
      e.stopPropagation();
      const key = favBtn.dataset.ibFav;
      const entry = catalogByKey.get(key);
      const res = favourites.toggle(key);
      announce(res.on ? `Added ${entry?.title || 'indicator'} to favourites.` : `Removed ${entry?.title || 'indicator'} from favourites.`);
      render();
      return true;
    }
    const addBtn = e.target.closest('[data-ib-add]');
    if (addBtn) {
      e.stopPropagation();
      toggleAddRemove(addBtn.dataset.ibAdd);
      return true;
    }
    const rmBtn = e.target.closest('[data-ib-rm]');
    if (rmBtn) {
      e.stopPropagation();
      toggleAddRemove(rmBtn.dataset.ibRm);
      return true;
    }
    return false;
  };

  listEl.addEventListener('click', e => {
    if (handleRowActions(e)) return;
    const row = e.target.closest('[data-ib-row]');
    if (!row) return;
    selectedKey = row.dataset.ibRow;
    settingsMode = false;
    render();
  });

  detailEl.addEventListener('click', e => { handleRowActions(e); });

  tabsEl.addEventListener('click', e => {
    const btn = e.target.closest('[data-ib-tab]');
    if (!btn) return;
    tab = btn.dataset.ibTab;
    settingsMode = false;
    statusText = '';
    if (tab === 'Templates' && query) {
      query = '';
      searchInput.value = '';
    }
    render();
  });

  tabsEl.addEventListener('keydown', e => {
    const buttons = [...tabsEl.querySelectorAll('[data-ib-tab]')];
    const at = buttons.indexOf(document.activeElement);
    if (at < 0) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const next = buttons[(at + (e.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length];
      next.focus();
      next.click();
    }
  });

  searchInput.addEventListener('input', () => {
    query = searchInput.value;
    if (tab === 'Templates' && query.trim()) tab = 'All';
    settingsMode = false;
    statusText = '';
    render();
  });

  searchInput.addEventListener('keydown', e => {
    if (!visibleEntries.length || tab === 'Templates') return;
    const curIdx = visibleEntries.findIndex(h => h.entry.key === selectedKey);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = visibleEntries[(curIdx + 1) % visibleEntries.length];
      selectedKey = next.entry.key;
      settingsMode = false;
      render();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const next = visibleEntries[(curIdx - 1 + visibleEntries.length) % visibleEntries.length];
      selectedKey = next.entry.key;
      settingsMode = false;
      render();
    } else if (e.key === 'Enter' && selectedKey) {
      e.preventDefault();
      toggleAddRemove(selectedKey);
    }
  });

  clearSearchBtn.addEventListener('click', () => {
    query = '';
    searchInput.value = '';
    statusText = '';
    render();
    searchInput.focus();
  });

  host.querySelector('[data-ib-close]')?.addEventListener('click', () => options.onClose?.());

  const offFav = favourites.on('change', () => render());
  const offTpl = templates.on('change', () => render());

  const repaintPreview = () => {
    const canvas = detailEl.querySelector('.ib-preview-canvas');
    const entry = catalogByKey.get(selectedKey);
    if (canvas && entry) {
      const ctxData = typeof options.getChartContext === 'function' ? options.getChartContext() : null;
      renderIndicatorPreview(canvas, entry, ctxData);
    }
  };

  let themeObs = null;
  if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined' && document.documentElement) {
    themeObs = new MutationObserver(() => repaintPreview());
    themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  render();

  return {
    refresh() { render(); },
    setSymbol(nextMeta) {
      symbol = nextMeta;
      catalog = buildIndicatorCatalog({ indicators: options.indicators, studies: options.studies, symbol });
      catalogByKey = new Map(catalog.map(e => [e.key, e]));
      render();
    },
    repaintPreview,
    destroy() {
      offFav();
      offTpl();
      themeObs?.disconnect();
    },
  };
}

let activeBrowserDialog = null;

/** Open the Indicator Browser in Gravity's modal dialog layer. */
export function openIndicatorBrowser(options = {}) {
  if (activeBrowserDialog) { activeBrowserDialog.close(); activeBrowserDialog = null; }
  let mounted = null;
  const dlg = openDialog((d, close) => {
    d.classList.add('card', 'ib-dialog');
    d.setAttribute('aria-label', 'Indicator browser');
    mounted = mountIndicatorBrowser(d, { ...options, onClose: close });
  }, {
    width: 960,
    onClose() {
      mounted?.destroy();
      if (activeBrowserDialog === dlg) activeBrowserDialog = null;
      options.onClose?.();
    },
  });
  activeBrowserDialog = dlg;
  return { ...dlg, browser: mounted };
}
