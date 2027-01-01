// Indicator browser: live/illustrative preview, favourites, local plain-word synonym search,
// multi-indicator & per-indicator templates, and short how-to-use guides.
import { icon } from '../../icons.js';
import { escapeHTML, store } from '../../util.js';
import { openDialog, toast } from '../popover.js';
import { mountSettings } from '../indicator-settings.js';
import { presets as defaultPresets, NAME_MAX } from '../../data/indicator-presets.js';
import { indicatorArtwork } from '../indicator-art.js';
import { OF_INDICATORS } from '../../chart/of-indicators.js';
import { STUDIES, studyDefaults, studyTitle, studyDescription } from '../../chart/studies.js';
import { packInputs } from '../../chart/indicator-inputs.js';

const DEFAULT_MAX_INDICATORS = 10; // matches MAX_INDICATORS in chart/indicators.js without pulling hub.js into Node tests
const isOrderFlow = def => !!def && def.group === 'Order Flow';
import { getGuide } from './guides.js';
import { browserResults, recentWith } from './results.js';
import {
  IndicatorFavourites,
  IndicatorTemplates,
  checkIndicatorAvailability,
  entryKey,
} from './state.js';
import { renderIndicatorPreview } from './preview.js';

// Keep the browser usable with built-ins when the registry loader reports a missing library.
const { INDICATORS = {}, defaultInputs: libraryDefaultInputs } =
  await import('../../indicators/index.js').catch(() => ({}));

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
      description: root ? studyDescription(st, root) : st.desc,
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
      ${rows.map(([label, text]) => `<div class="ib-guide-item"><dt>${escapeHTML(label)}</dt><dd>${escapeHTML((text || '—').replaceAll('`', ''))}</dd></div>`).join('')}
    </dl>
  </div>`;
}

function placement(entry) {
  const position = entry.position === 'pane' ? 'Own pane' : 'On price';
  return position + (entry.needs?.includes('trades') ? ' · uses the tape' : '');
}

/** Render one indicator row for the browser list as safe HTML. */
export function indicatorRowHTML(entry, {
  selected = false,
  favourite = false,
  activeCount = 0,
  availability = { available: true, mode: 'exact', badge: '', reason: '' },
  maxSlots = DEFAULT_MAX_INDICATORS,
  slotsFull = false,
  index = 0,
} = {}) {
  const canAdd = availability.available && (entry.slotFree || !slotsFull);
  const addDisabledReason = !availability.available
    ? availability.reason
    : (!entry.slotFree && slotsFull ? `Up to ${maxSlots} non-order-flow indicators per chart.` : '');

  const badges = [];
  if (entry.isStudy) badges.push('<span class="ib-pill built-in">Built-in</span>');
  if (availability.mode === 'estimate') badges.push('<span class="ib-pill estimate">Estimate</span>');
  if (!availability.available) badges.push('<span class="ib-pill unavailable">Unavailable</span>');
  const tabIndex = selected ? 0 : -1;
  const actionBtn = activeCount > 0
    ? `<button type="button" tabindex="${tabIndex}" class="ib-act-btn outline" data-ib-rm="${escapeHTML(entry.key)}" aria-label="Remove ${escapeHTML(entry.title)}">Remove</button>`
    : `<button type="button" tabindex="${tabIndex}" class="ib-act-btn" data-ib-add="${escapeHTML(entry.key)}" aria-label="Add ${escapeHTML(entry.title)}"${canAdd ? '' : ` disabled title="${escapeHTML(addDisabledReason)}"`}>Add</button>`;

  return `<div class="ib-row${selected ? ' selected' : ''}${availability.available ? '' : ' is-unavailable'}" role="listitem" data-ib-row="${escapeHTML(entry.key)}" data-idx="${index}">
    <button class="ib-open" type="button" aria-current="${selected}" tabindex="${tabIndex}">
      <span class="ind-thumb" aria-hidden="true">${indicatorArtwork(entry)}</span>
      <span class="ib-row-main">
        <span class="ib-row-title">${escapeHTML(entry.title)}${badges.join('')}</span>
        <span class="ib-row-desc">${escapeHTML(entry.description || getGuide(entry.id, { isStudy: entry.isStudy })?.shows || '')}</span>
        <span class="ib-row-meta">${placement(entry)}${entry.slotFree ? ' · No slot' : ''}</span>
        ${availability.available ? '' : `<span class="ib-reason">${escapeHTML(availability.reason)}</span>`}
      </span>
    </button>
    <button type="button" tabindex="${tabIndex}" class="ib-star${favourite ? ' on' : ''}" data-ib-fav="${escapeHTML(entry.key)}" aria-pressed="${favourite}" aria-label="Favourite ${escapeHTML(entry.title)}">${icon('star', 16, 1.7)}</button>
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

  let tab = options.initialTab || store.get('indicatorCategory', 'All');
  const savedRecent = store.get('indicatorRecent', []);
  let recent = Array.isArray(savedRecent) ? savedRecent.slice(0, 10) : [];
  const record = entry => {
    recent = recentWith(recent, entry.key);
    store.set('indicatorRecent', recent);
  };
  const add = (entry, settings) => {
    if (options.onAdd?.(entry, settings) !== false) record(entry);
  };
  let query = options.initialQuery || '';
  let selectedKey = null;
  let settingsMode = false;
  let visibleEntries = [];
  let statusText = '';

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
      <div class="ib-search-box">
        ${icon('search', 17, 1.8)}
        <input type="text" class="ib-search-input" value="${escapeHTML(query)}"
          placeholder="Search indicators…"
          aria-label="Search indicators" data-autofocus>
        <button type="button" class="ib-clear-search hidden" data-ib-clear aria-label="Clear search">${icon('x', 13, 2)}</button>
      </div>
      <div class="ib-filters">
        <select aria-label="Indicator placement"><option value="">Any placement</option><option value="price">On price</option><option value="pane">Own pane</option></select>
        <label><input type="checkbox">Available for this symbol</label>
      </div>
      <div class="ib-slots" data-ib-slots></div>
      ${options.onClose ? `<button type="button" class="ib-icon-btn" data-ib-close aria-label="Close">${icon('x', 16, 1.8)}</button>` : ''}
    </div>
    <div class="ib-body" data-ib-body>
      <nav class="ib-tabs" aria-label="Indicator categories" data-ib-tabs></nav>
      <div class="ib-list-pane" role="list" aria-label="Indicators" data-ib-list></div>
      <section class="ib-detail-pane" aria-label="Indicator details" data-ib-detail></section>
      <div class="ib-templates-pane hidden" data-ib-templates></div>
    </div>
    <div class="ib-footer">
      <div class="ib-hints">
        <span><kbd>↑</kbd><kbd>↓</kbd> Browse</span>
        <span><kbd>↵</kbd> Add or open</span>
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
  const position = host.querySelector('.ib-filters select');
  const available = host.querySelector('.ib-filters input');
  const compactPhone = window.matchMedia('(max-width: 779px)');
  const compact = window.matchMedia('(max-width: 1099px)');
  const statusEl = host.querySelector('[data-ib-status]');

  const announce = msg => {
    statusText = msg;
    statusEl.textContent = msg;
  };

  const icons = {
    All: 'layout-grid', 'On this chart': 'chart-candlestick', Favourites: 'star',
    Recent: 'clock', Templates: 'layers', 'Order Flow': 'activity',
    'Volume and Profile': 'chart-column', Trend: 'trending-up', Momentum: 'gauge',
    Volatility: 'waves', 'Price Structure': 'spline', Options: 'grid-2x2',
    'Statistics and Macro': 'globe', Strategies: 'code-xml',
  };

  const renderTabs = counts => {
    tabsEl.innerHTML = [...counts].map(([name, count]) => `
      <button type="button" class="ib-tab${tab === name ? ' active' : ''}" aria-pressed="${tab === name}"
        data-ib-tab="${escapeHTML(name)}" tabindex="${tab === name ? 0 : -1}">
        ${icon(icons[name] || 'list', 16, 1.7)}${escapeHTML(name)}<span class="ib-tab-cnt">${count}</span>
      </button>`).join('');
  };

  const renderSlots = active => {
    slotsEl.innerHTML = `${icon('layers', 13, 1.7)}<span><b>${active.counted}</b> / ${maxSlots} slots</span>`;
  };

  const renderDetail = active => {
    if (compact.matches && !bodyEl.classList.contains('show-detail')) return;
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
      detailEl.querySelector('[data-ib-settings-back]').onclick = () => {
        settingsMode = false;
        renderDetail(getActive());
        detailEl.querySelector('[data-ib-configure]').focus();
      };
      const apply = entry.isStudy && count > 0 && options.onApplyStudy;
      mountSettings(detailEl.querySelector('.ib-settings-host'), {
        key: entry.key,
        def: entry,
        defaults: () => defaultsFor(entry),
        settings: null,
        ...(entry.isStudy ? options.studyOptions?.(entry.id) : {}),
        actions: [{
          id: apply ? 'apply' : 'add',
          label: apply ? 'Apply' : 'Add to chart',
          primary: true,
          disabled: !canAdd,
          run: v => {
            if (apply) {
              apply(entry.id, v);
              announce(`Applied settings to ${entry.title}.`);
            } else {
              const packed = packInputs(entry, v.inputs, v.own);
              add(entry, { inputs: packed, own: v.own, tfs: v.tfs });
              announce(`Added ${entry.title} with custom settings.`);
            }
            settingsMode = false;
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
      <button type="button" class="ib-back-btn ib-back">${icon('chevron-left', 16)} Back</button>
      <div class="ib-preview-wrap">
        <canvas class="ib-preview-canvas" width="320" height="136" aria-label="${escapeHTML(entry.title)} preview"></canvas>
        <div class="ib-preview-caption" data-ib-caption></div>
      </div>
      <div class="ib-detail-head">
        <div class="ib-detail-titles">
          <h3 class="ib-detail-title">${escapeHTML(entry.title)}</h3>
          <div class="ib-detail-meta">${escapeHTML(entry.group)} · ${placement(entry)} · ${entry.slotFree ? 'No slot used' : 'Uses 1 slot'}${entry.isStudy ? ' · Built in' : ''}</div>
        </div>
        <div class="ib-detail-actions">
          <button type="button" class="ib-star lg${fav ? ' on' : ''}" data-ib-fav="${escapeHTML(entry.key)}" aria-pressed="${fav}" aria-label="${fav ? 'Remove from favourites' : 'Add to favourites'}">${icon('star', 15, 1.7)}</button>
          <button type="button" class="ib-act-btn outline" data-ib-configure${canAdd ? '' : ' disabled'}>Configure</button>
          ${count > 0
            ? `<button type="button" class="ib-act-btn outline" data-ib-rm="${escapeHTML(entry.key)}">Remove</button>`
            : `<button type="button" class="ib-act-btn primary" data-ib-add="${escapeHTML(entry.key)}"${canAdd ? '' : ` disabled title="${escapeHTML(avail.reason || 'Indicator slots full')}"`}>Add to chart</button>`}
        </div>
      </div>
      <div>${escapeHTML(entry.description || '')}</div>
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
      detailEl.scrollTop = 0;
      renderDetail(getActive());
      detailEl.querySelector('[data-ib-settings-back]').focus();
    });
    detailEl.querySelectorAll('[data-ib-add-preset]').forEach(btn => {
      btn.addEventListener('click', () => {
        const tpl = indTemplates[+btn.dataset.ibAddPreset];
        if (!tpl) return;
        add(entry, { inputs: tpl.inputs || {}, tfs: tpl.tfs || null, templateName: tpl.name });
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
        let slots = maxSlots - getActive().counted;
        const fitting = availableIndicators.filter(({ entry }) => entry.slotFree || slots-- > 0);
        const overflow = availableIndicators.length - fitting.length;
        const items = [...availableStudies, ...fitting];
        if (typeof options.onApplyTemplate === 'function') {
          options.onApplyTemplate(tpl, { availableIndicators: fitting, availableStudies, skipped });
          for (const item of items) record(item.entry);
        } else {
          for (const item of items) add(item.entry, item);
        }
        announce(`Applied template “${tpl.name}”${skipped.length ? ` (${skipped.length} unavailable skipped)` : ''}${overflow ? ` (${overflow} over slot limit)` : ''}.`);
        render();
      });
    });

    templatesEl.querySelectorAll('[data-tpl-del]').forEach(btn => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.tplDel;
        templates.delete(name);
        announce(`Deleted template “${name}”.`);
      });
    });

    templatesEl.querySelectorAll('[data-single-preset]').forEach(btn => {
      btn.addEventListener('click', () => {
        const rec = singlePresets[+btn.dataset.singlePreset];
        if (!rec) return;
        if (!rec.entry.slotFree && getActive().counted >= maxSlots) return announce('Indicator slots full.');
        add(rec.entry, { inputs: rec.preset.inputs || {}, tfs: rec.preset.tfs || null, templateName: rec.preset.name });
        announce(`Added ${rec.entry.title} (${rec.preset.name}).`);
        render();
      });
    });
  };

  const renderList = active => {
    if (!visibleEntries.some(h => h.entry.key === selectedKey)) {
      selectedKey = visibleEntries[0]?.entry.key;
      settingsMode = false;
      listEl.scrollTop = 0;
      detailEl.scrollTop = 0;
      if (!selectedKey) bodyEl.classList.remove('show-detail');
    }
    const favSet = new Set(favourites.list());
    let previous = '';
    listEl.innerHTML = visibleEntries.map(({ entry }, index) => {
      const label = query.trim() || tab === 'Recent' || !entry.subheading
        ? entry.category : [tab === entry.category ? '' : entry.category, entry.subheading].filter(Boolean).join(' / ');
      const heading = label === previous ? '' : `<div class="ib-heading" role="presentation">${escapeHTML(label)}</div>`;
      previous = label;
      return heading + indicatorRowHTML(entry, {
        selected: entry.key === selectedKey,
        favourite: favSet.has(entry.key),
        activeCount: activeCountOf(entry, active),
        availability: checkIndicatorAvailability(entry, symbol),
        slotsFull: active.counted >= maxSlots,
        maxSlots, index,
      });
    }).join('') || '<div class="ib-empty">No indicators in this view.</div>';
    renderDetail(active);
  };

  const render = () => {
    const focused = document.activeElement;
    const row = focused?.closest('[data-ib-row]');
    const active = getActive();
    const { rows, counts } = browserResults(catalog, {
      tab, query, active, symbol, recent, favourites: favourites.list(), templates: templates.all().length,
      position: position.value, availableOnly: available.checked,
    });
    if (!counts.has(tab)) tab = 'All';
    visibleEntries = rows;
    clearSearchBtn.classList.toggle('hidden', !query);
    renderTabs(counts);
    renderSlots(active);
    const showTemplates = tab === 'Templates';
    listEl.classList.toggle('hidden', showTemplates);
    detailEl.classList.toggle('hidden', showTemplates);
    templatesEl.classList.toggle('hidden', !showTemplates);
    if (showTemplates) renderTemplatesView(active);
    else renderList(active);
    statusEl.textContent = statusText || (showTemplates ? `${templates.all().length} templates`
      : `${rows.length} indicator${rows.length === 1 ? '' : 's'}`);
    if (focused && !focused.isConnected) {
      const replacement = row && listEl.querySelector(`[data-ib-row="${CSS.escape(row.dataset.ibRow)}"]`);
      const control = focused.matches('.ib-star') ? '.ib-star' : '.ib-act-btn';
      const target = focused.matches('.ib-tab') ? tabsEl.querySelector('.active')
        : replacement?.querySelector(control) || searchInput;
      target.focus({ preventScroll: true });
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
      add(entry, null);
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

  const selectedButton = () => listEl.querySelector('.selected .ib-open');
  const select = (index, open = false) => {
    const current = selectedButton();
    current?.closest('.ib-row').classList.remove('selected');
    current?.setAttribute('aria-current', 'false');
    current?.closest('.ib-row').querySelectorAll('button').forEach(btn => { btn.tabIndex = -1; });
    selectedKey = visibleEntries[index].entry.key;
    const row = listEl.querySelector(`[data-idx="${index}"]`);
    row.classList.add('selected');
    const button = selectedButton();
    row.querySelectorAll('button').forEach(btn => { btn.tabIndex = 0; });
    button.setAttribute('aria-current', 'true');
    row.scrollIntoView({ block: 'nearest' });
    settingsMode = false;
    bodyEl.classList.toggle('show-detail', open);
    detailEl.scrollTop = 0;
    renderDetail(getActive());
    if (open && compact.matches) detailEl.querySelector('.ib-back').focus();
    else button.focus({ preventScroll: true });
  };

  listEl.addEventListener('click', e => {
    if (handleRowActions(e)) return;
    const row = e.target.closest('[data-ib-row]');
    if (row) select(Number(row.dataset.idx), true);
  });

  detailEl.addEventListener('click', e => {
    if (e.target.closest('.ib-back')) {
      bodyEl.classList.remove('show-detail');
      selectedButton()?.focus();
    } else handleRowActions(e);
  });

  const resetView = () => {
    bodyEl.classList.remove('show-detail');
    statusText = '';
    settingsMode = false;
    selectedKey = null;
    render();
    tabsEl.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  tabsEl.addEventListener('click', e => {
    const btn = e.target.closest('[data-ib-tab]');
    if (!btn) return;
    tab = btn.dataset.ibTab;
    store.set('indicatorCategory', tab);
    if (tab === 'Templates') query = searchInput.value = '';
    resetView();
  });

  tabsEl.addEventListener('keydown', e => {
    const buttons = [...tabsEl.querySelectorAll('button')];
    const at = buttons.indexOf(e.target);
    if (e.key === 'ArrowRight' && !compactPhone.matches && selectedButton() && tab !== 'Templates') {
      e.preventDefault();
      selectedButton().focus();
      return;
    }
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    buttons[(at + step + buttons.length) % buttons.length].focus();
  });

  const search = () => {
    query = searchInput.value;
    tab = query.trim() ? 'All' : options.initialTab || store.get('indicatorCategory', 'All');
    resetView();
  };
  searchInput.addEventListener('input', search);
  position.addEventListener('change', resetView);
  available.addEventListener('change', resetView);

  const navigate = e => {
    if (e.key === 'ArrowLeft' && e.target !== searchInput) {
      e.preventDefault();
      tabsEl.querySelector('.active').focus();
      return;
    }
    if (!visibleEntries.length) return;
    const at = e.target.closest('[data-ib-row]')?.dataset.idx;
    const index = at == null ? visibleEntries.findIndex(h => h.entry.key === selectedKey) : Number(at);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      select((index + step + visibleEntries.length) % visibleEntries.length);
    } else if (e.key === 'ArrowRight' && e.target !== searchInput) {
      e.preventDefault();
      select(index, true);
      if (!compact.matches) detailEl.querySelector('.ib-star')?.focus();
    } else if (e.key === 'Enter' && e.target === searchInput) {
      e.preventDefault();
      const entry = catalogByKey.get(selectedKey);
      if (activeCountOf(entry, getActive()) || !checkIndicatorAvailability(entry, symbol).available) select(index, true);
      else toggleAddRemove(selectedKey);
    }
  };
  searchInput.addEventListener('keydown', navigate);
  listEl.addEventListener('keydown', navigate);

  const clear = () => {
    searchInput.value = '';
    search();
    searchInput.focus();
  };
  clearSearchBtn.addEventListener('click', clear);
  host.addEventListener('dialog-escape', e => {
    if (query && !e.defaultPrevented) {
      e.preventDefault();
      clear();
    }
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

  compact.addEventListener('change', resetView);
  resetView();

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
      compact.removeEventListener('change', resetView);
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
    width: 1240,
    onClose() {
      mounted?.destroy();
      if (activeBrowserDialog === dlg) activeBrowserDialog = null;
      options.onClose?.();
    },
  });
  activeBrowserDialog = dlg;
  if (options.libraryMissing) toast('The indicator library failed to load. See the console.', 4000);
  return { ...dlg, browser: mounted };
}
