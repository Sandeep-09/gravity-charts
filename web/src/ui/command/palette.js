// Command palette (Cmd/Ctrl+K) and editable keyboard shortcuts editor UI.
import { icon } from '../../icons.js';
import { escapeHTML } from '../../util.js';
import { openDialog } from '../popover.js';
import { CATEGORIES, CommandSearch, commandKey } from './search.js';
import { formatChordParts, isMacPlatform, normalizeChord, validateChord } from './shortcuts.js';

const CATEGORY_LABEL = Object.freeze({
  symbol: 'Symbol',
  indicator: 'Indicator',
  tool: 'Tool',
  layout: 'Layout',
  setting: 'Setting',
});

const CATEGORY_ICON = Object.freeze({
  symbol: 'trending-up',
  indicator: 'activity',
  tool: 'pen-tool',
  layout: 'layout-grid',
  setting: 'sliders-horizontal',
});

/** Render keycap badges for a canonical chord string. */
export function chordHTML(chord, { mac = isMacPlatform() } = {}) {
  const parts = formatChordParts(chord, { mac });
  if (!parts.length) return '<span class="cmd-unbound">Unassigned</span>';
  return `<span class="cmd-kbd">${parts.map(p => `<kbd>${escapeHTML(p)}</kbd>`).join('')}</span>`;
}

/** Render one command search result row as safe HTML. */
export function commandRowHTML(item, { active = false, idPrefix = 'cmd-opt', index = 0, mac = isMacPlatform() } = {}) {
  const catLabel = CATEGORY_LABEL[item.category] || item.category;
  const icName = item.icon || CATEGORY_ICON[item.category] || 'search';
  const badge = item.badge ? `<span class="cmd-badge">${escapeHTML(item.badge)}</span>` : '';
  const disabledNote = item.disabled && item.disabledReason
    ? `<span class="cmd-disabled-reason">${escapeHTML(item.disabledReason)}</span>`
    : '';
  const sub = item.subtitle ? `<span class="cmd-sub">${escapeHTML(item.subtitle)}</span>` : '';
  const kbd = item.shortcut ? chordHTML(item.shortcut, { mac }) : '';
  return `<div class="cmd-row${active ? ' active' : ''}${item.disabled ? ' disabled' : ''}" id="${escapeHTML(idPrefix)}-${index}" role="option" aria-selected="${active}" aria-disabled="${item.disabled ? 'true' : 'false'}" data-idx="${index}" data-key="${escapeHTML(commandKey(item))}">
    <span class="cmd-row-ic" aria-hidden="true">${icon(icName, 15, 1.7)}</span>
    <span class="cmd-row-main">
      <span class="cmd-row-title">${escapeHTML(item.title)}${badge}</span>
      ${sub || disabledNote ? `<span class="cmd-row-meta">${sub}${disabledNote}</span>` : ''}
    </span>
    <span class="cmd-row-right">
      <span class="cmd-cat-tag">${escapeHTML(catLabel)}</span>
      ${kbd}
    </span>
  </div>`;
}

/** Render one editable shortcut row as safe HTML. */
export function shortcutRowHTML(action, { capturing = false, pending = null, mac = isMacPlatform() } = {}) {
  const hasConflict = action.conflicts && action.conflicts.length > 0;
  const conflictNames = hasConflict ? action.conflicts.map(c => c.label).join(', ') : '';
  const chordDisplay = capturing
    ? '<span class="sc-capture-msg">Press keys… (Esc cancel · Bksp clear)</span>'
    : chordHTML(action.chord, { mac });
  const pendingHTML = pending
    ? `<div class="sc-conflict-box" role="alert">
        <div class="sc-conflict-text">
          <strong>${escapeHTML(formatChordParts(pending.chord, { mac }).join(mac ? ' ' : '+'))}</strong>
          ${pending.conflicts.length ? ` conflicts with ${escapeHTML(pending.conflicts.map(c => `${c.label} (${c.category})`).join(', '))}.` : ''}
          ${pending.warning ? ` ${escapeHTML(pending.warning)}` : ''}
        </div>
        <div class="sc-conflict-actions">
          ${pending.conflicts.length ? `<button type="button" class="btn primary sc-btn-sm" data-sc-act="reassign" data-id="${escapeHTML(action.id)}">Replace existing</button>` : ''}
          <button type="button" class="btn sc-btn-sm" data-sc-act="keep" data-id="${escapeHTML(action.id)}">${pending.conflicts.length ? 'Keep both' : 'Use anyway'}</button>
          <button type="button" class="btn sc-btn-sm" data-sc-act="cancel-pending" data-id="${escapeHTML(action.id)}">Cancel</button>
        </div>
      </div>`
    : '';

  return `<div class="sc-row${hasConflict ? ' conflict' : ''}${capturing ? ' capturing' : ''}" data-sc-row="${escapeHTML(action.id)}">
    <div class="sc-info">
      <div class="sc-label">${escapeHTML(action.label)}${action.isCustom ? '<span class="sc-custom-dot">Custom</span>' : ''}</div>
      ${hasConflict ? `<div class="sc-warn" role="status">Conflict with: ${escapeHTML(conflictNames)}</div>` : ''}
    </div>
    <div class="sc-controls">
      <button type="button" class="sc-key-btn${capturing ? ' recording' : ''}" data-sc-edit="${escapeHTML(action.id)}" aria-label="Edit shortcut for ${escapeHTML(action.label)}" ${action.editable ? '' : 'disabled'}>${chordDisplay}</button>
      <button type="button" class="sc-reset-btn" data-sc-reset="${escapeHTML(action.id)}" aria-label="Reset shortcut for ${escapeHTML(action.label)}" title="Reset to default" ${action.isCustom ? '' : 'disabled'}>${icon('rotate-ccw', 13, 1.8)}</button>
    </div>
    ${pendingHTML}
  </div>`;
}

/**
 * Mount the editable keyboard shortcuts editor inside `host`.
 * Returns { destroy(), isCapturing() }.
 */
export function mountShortcutsEditor(host, shortcuts, { mac = isMacPlatform(), onBack = null } = {}) {
  let query = '';
  let capturingId = null;
  let pending = null; // { id, chord, conflicts, warning }
  let statusMsg = '';

  host.innerHTML = `<div class="sc-editor">
    <div class="sc-toolbar">
      ${onBack ? `<button type="button" class="cmd-back-btn" data-sc-back aria-label="Back to command search">${icon('chevron-left', 14, 2)} Back</button>` : ''}
      <label class="sc-search-wrap">
        ${icon('search', 15, 1.8)}
        <input type="text" class="sc-search" placeholder="Filter shortcuts or keys…" aria-label="Filter shortcuts" data-autofocus>
      </label>
      <button type="button" class="btn sc-reset-all" data-sc-reset-all>Reset all</button>
    </div>
    <div class="sc-summary" data-sc-summary></div>
    <div class="sc-list" data-sc-list></div>
    <div class="sc-status" role="status" aria-live="polite" data-sc-status></div>
  </div>`;

  const searchInput = host.querySelector('.sc-search');
  const summaryEl = host.querySelector('[data-sc-summary]');
  const listEl = host.querySelector('[data-sc-list]');
  const statusEl = host.querySelector('[data-sc-status]');
  const resetAllBtn = host.querySelector('[data-sc-reset-all]');
  const backBtn = host.querySelector('[data-sc-back]');

  const announce = msg => {
    statusMsg = msg;
    statusEl.textContent = msg;
  };

  const stopCapture = () => {
    if (capturingId !== null) {
      capturingId = null;
      shortcuts.setPaused(false);
    }
  };

  const render = () => {
    const all = shortcuts.list();
    const conflictsMap = shortcuts.allConflicts();
    const customCount = all.filter(a => a.isCustom).length;
    const conflictCount = conflictsMap.size;

    resetAllBtn.disabled = !shortcuts.hasCustomBindings();
    summaryEl.innerHTML = `<span>${all.length} shortcuts · ${customCount} custom</span>`
      + (conflictCount > 0
        ? `<span class="sc-summary-warn" role="alert">${conflictCount} conflicting binding${conflictCount === 1 ? '' : 's'}</span>`
        : '<span class="sc-summary-ok">No conflicts</span>');

    const q = query.trim().toLowerCase();
    const filtered = all.filter(a => {
      if (!q) return true;
      const chordStr = a.chord ? formatChordParts(a.chord, { mac }).join(' ').toLowerCase() : 'unassigned';
      return a.label.toLowerCase().includes(q)
        || a.category.toLowerCase().includes(q)
        || a.id.toLowerCase().includes(q)
        || chordStr.includes(q);
    });

    if (!filtered.length) {
      listEl.innerHTML = '<div class="cmd-empty">No shortcuts match your filter.</div>';
      return;
    }

    const byCat = new Map();
    for (const a of filtered) {
      let arr = byCat.get(a.category);
      if (!arr) byCat.set(a.category, arr = []);
      arr.push(a);
    }

    listEl.innerHTML = [...byCat.entries()].map(([cat, rows]) =>
      `<div class="cmd-sec">${escapeHTML(cat)}</div>`
      + rows.map(a => shortcutRowHTML(a, {
        capturing: capturingId === a.id,
        pending: pending && pending.id === a.id ? pending : null,
        mac,
      })).join('')
    ).join('');

    if (capturingId) {
      const btn = listEl.querySelector(`[data-sc-edit="${CSS.escape(capturingId)}"]`);
      btn?.focus();
    }
  };

  const onCaptureKeydown = e => {
    if (!capturingId) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') {
      const prevId = capturingId;
      stopCapture();
      pending = null;
      announce('Shortcut edit cancelled.');
      render();
      listEl.querySelector(`[data-sc-edit="${CSS.escape(prevId)}"]`)?.focus();
      return;
    }
    if (e.key === 'Backspace' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      const id = capturingId;
      stopCapture();
      pending = null;
      shortcuts.clearChord(id);
      announce('Shortcut cleared.');
      render();
      return;
    }
    const chord = normalizeChord(e);
    if (!chord) return; // modifier-only press, keep listening
    const id = capturingId;
    stopCapture();
    const check = validateChord(chord);
    if (!check.ok) {
      announce(check.error);
      render();
      return;
    }
    const conflicts = shortcuts.findConflicts(check.chord, id);
    if (conflicts.length || check.warning) {
      pending = {
        id,
        chord: check.chord,
        conflicts: conflicts.map(c => ({ id: c.id, label: c.label, category: c.category })),
        warning: check.warning,
      };
      announce(conflicts.length
        ? `Conflict with ${conflicts.map(c => c.label).join(', ')}. Choose Replace existing, Keep both, or Cancel.`
        : check.warning);
      render();
      return;
    }
    shortcuts.setChord(id, check.chord);
    pending = null;
    announce(`Shortcut updated to ${formatChordParts(check.chord, { mac }).join(mac ? ' ' : '+')}.`);
    render();
  };

  const onDialogEscape = e => {
    if (capturingId || pending) {
      e.preventDefault();
      stopCapture();
      pending = null;
      announce('Shortcut edit cancelled.');
      render();
    }
  };

  host.addEventListener('keydown', onCaptureKeydown, true);
  host.addEventListener('dialog-escape', onDialogEscape);

  searchInput.addEventListener('input', () => {
    query = searchInput.value;
    render();
  });

  if (backBtn && onBack) backBtn.addEventListener('click', () => { stopCapture(); onBack(); });

  resetAllBtn.addEventListener('click', () => {
    stopCapture();
    pending = null;
    shortcuts.resetAll();
    announce('All shortcuts reset to defaults.');
    render();
  });

  listEl.addEventListener('click', e => {
    const editBtn = e.target.closest('[data-sc-edit]');
    if (editBtn) {
      const id = editBtn.dataset.scEdit;
      pending = null;
      if (capturingId === id) {
        stopCapture();
        announce('Shortcut edit cancelled.');
      } else {
        capturingId = id;
        shortcuts.setPaused(true);
        announce('Press the new shortcut keys. Escape cancels; Backspace clears.');
      }
      render();
      return;
    }
    const resetBtn = e.target.closest('[data-sc-reset]');
    if (resetBtn) {
      const id = resetBtn.dataset.scReset;
      stopCapture();
      pending = null;
      const res = shortcuts.reset(id);
      announce(res.conflicts?.length
        ? `Shortcut reset, but conflicts with ${res.conflicts.map(c => c.label).join(', ')}.`
        : 'Shortcut reset to default.');
      render();
      return;
    }
    const actBtn = e.target.closest('[data-sc-act]');
    if (actBtn && pending && pending.id === actBtn.dataset.id) {
      const act = actBtn.dataset.scAct;
      const p = pending;
      pending = null;
      if (act === 'reassign') {
        shortcuts.setChord(p.id, p.chord, { reassign: true });
        announce('Shortcut assigned and previous conflicting binding cleared.');
      } else if (act === 'keep') {
        shortcuts.setChord(p.id, p.chord, { reassign: false });
        announce('Shortcut saved with warning.');
      } else {
        announce('Shortcut change cancelled.');
      }
      render();
    }
  });

  const offChange = shortcuts.on('change', () => render());
  render();

  return {
    isCapturing: () => capturingId !== null,
    destroy() {
      stopCapture();
      offChange();
      host.removeEventListener('keydown', onCaptureKeydown, true);
      host.removeEventListener('dialog-escape', onDialogEscape);
    },
  };
}

let activeDialog = null;

/** Open the standalone Keyboard Shortcuts Editor modal dialog. */
export function openShortcutsDialog(shortcuts, opts = {}) {
  if (activeDialog) { activeDialog.close(); activeDialog = null; }
  let editor = null;
  const dlg = openDialog((d, close) => {
    d.classList.add('card', 'sc-dialog');
    d.setAttribute('aria-label', 'Keyboard shortcuts');
    d.innerHTML = `<div class="dlg-head">
      <span>Keyboard shortcuts</span>
      <span class="sp"></span>
      <button type="button" data-close aria-label="Close">${icon('x', 16, 1.8)}</button>
    </div>
    <div class="sc-host"></div>`;
    d.querySelector('[data-close]').onclick = close;
    editor = mountShortcutsEditor(d.querySelector('.sc-host'), shortcuts, { mac: opts.mac });
  }, {
    width: 640,
    onClose() {
      editor?.destroy();
      if (activeDialog === dlg) activeDialog = null;
      opts.onClose?.();
    },
  });
  activeDialog = dlg;
  return dlg;
}

/**
 * Mount the interactive Command Search palette inside `host`.
 * Accepts either a `CommandSearch` instance or `{ providers, recents, shortcuts }`.
 */
export function mountCommandPalette(host, options = {}) {
  const engine = options.search instanceof CommandSearch
    ? options.search
    : new CommandSearch({ providers: options.providers, recents: options.recents, shortcuts: options.shortcuts });
  const shortcuts = options.shortcuts || engine.shortcuts || null;
  const mac = options.mac ?? isMacPlatform();
  const onClose = options.onClose || (() => {});
  const context = options.context || {};
  const idPrefix = 'cmd-opt-' + Math.random().toString(36).slice(2, 7);

  let mode = options.initialMode === 'shortcuts' && shortcuts ? 'shortcuts' : 'search';
  let activeCategory = options.initialCategory || 'all';
  let query = options.initialQuery || '';
  let activeIdx = 0;
  let visibleItems = [];
  let shortcutEditor = null;

  const renderShell = () => {
    if (shortcutEditor) { shortcutEditor.destroy(); shortcutEditor = null; }

    if (mode === 'shortcuts' && shortcuts) {
      host.innerHTML = `<div class="cmd-palette">
        <div class="cmd-head-bar">
          <span class="cmd-head-title">Keyboard shortcuts</span>
          <span class="sp"></span>
          <button type="button" class="cmd-icon-btn" data-close aria-label="Close">${icon('x', 16, 1.8)}</button>
        </div>
        <div class="cmd-shortcuts-slot"></div>
      </div>`;
      host.querySelector('[data-close]').onclick = () => onClose();
      shortcutEditor = mountShortcutsEditor(host.querySelector('.cmd-shortcuts-slot'), shortcuts, {
        mac,
        onBack: () => { mode = 'search'; renderShell(); },
      });
      host.querySelector('.sc-search')?.focus();
      return;
    }

    const conflictCount = shortcuts ? shortcuts.allConflicts().size : 0;
    host.innerHTML = `<div class="cmd-palette">
      <div class="cmd-search-bar">
        <span class="cmd-search-ic" aria-hidden="true">${icon('search', 18, 1.8)}</span>
        <input type="text" class="cmd-input" value="${escapeHTML(query)}"
          placeholder="Search symbols, indicators, tools, layouts, settings… ($ ~ / @ >)"
          aria-label="Command search" role="combobox" aria-autocomplete="list"
          aria-expanded="true" aria-controls="${idPrefix}-list" data-autofocus>
        ${shortcuts ? `<button type="button" class="cmd-mode-btn${conflictCount ? ' has-warn' : ''}" data-open-shortcuts title="Edit keyboard shortcuts">
          ${icon('sliders-horizontal', 13, 1.7)}<span>Shortcuts</span>${conflictCount ? `<span class="cmd-warn-pill">${conflictCount}</span>` : ''}
        </button>` : ''}
        <button type="button" class="cmd-icon-btn" data-close aria-label="Close">${icon('x', 16, 1.8)}</button>
      </div>
      <div class="cmd-tabs" role="tablist" aria-label="Filter category">
        ${CATEGORIES.map(c => `<button type="button" role="tab" class="cmd-tab${activeCategory === c.id ? ' active' : ''}" aria-selected="${activeCategory === c.id}" data-cat="${c.id}">
          <span>${escapeHTML(c.label)}</span>${c.prefix ? `<kbd>${escapeHTML(c.prefix)}</kbd>` : ''}
        </button>`).join('')}
      </div>
      <div class="cmd-list" id="${idPrefix}-list" role="listbox" aria-label="Search results"></div>
      <div class="cmd-foot">
        <div class="cmd-hints">
          <span><kbd>↑</kbd><kbd>↓</kbd> Move</span>
          <span><kbd>↵</kbd> Run</span>
          <span><kbd>Tab</kbd> Filters</span>
          <span><kbd>Esc</kbd> Close</span>
        </div>
        <div class="cmd-status" role="status" aria-live="polite"></div>
      </div>
    </div>`;

    const input = host.querySelector('.cmd-input');
    const tabsEl = host.querySelector('.cmd-tabs');
    const listEl = host.querySelector('.cmd-list');
    const statusEl = host.querySelector('.cmd-status');

    const syncTabs = effectiveCat => {
      tabsEl.querySelectorAll('[data-cat]').forEach(btn => {
        const on = btn.dataset.cat === effectiveCat;
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-selected', String(on));
      });
    };

    const runSelected = item => {
      if (!item) return;
      if (item.disabled) {
        statusEl.textContent = item.disabledReason || `${item.title} is unavailable.`;
        return;
      }
      const res = engine.execute(item, context);
      if (res.ok) onClose(item);
    };

    const updateActiveDom = () => {
      const rows = listEl.querySelectorAll('.cmd-row');
      rows.forEach(row => {
        const on = +row.dataset.idx === activeIdx;
        row.classList.toggle('active', on);
        row.setAttribute('aria-selected', String(on));
        if (on) {
          input.setAttribute('aria-activedescendant', row.id);
          row.scrollIntoView?.({ block: 'nearest' });
        }
      });
      if (!rows.length) input.removeAttribute('aria-activedescendant');
    };

    const renderList = () => {
      const result = engine.search(query, { activeCategory, context });
      visibleItems = result.items;
      syncTabs(result.effectiveCategory);

      if (activeIdx >= visibleItems.length) activeIdx = Math.max(0, visibleItems.length - 1);
      if (activeIdx < 0) activeIdx = 0;

      if (!visibleItems.length) {
        listEl.innerHTML = `<div class="cmd-empty">No matching commands${query.trim() ? ` for “${escapeHTML(query.trim())}”` : ''}.</div>`;
        input.removeAttribute('aria-activedescendant');
        statusEl.textContent = '0 results';
        return;
      }

      const parts = [];
      let idx = 0;
      if (!result.parsed.text && result.recents.length) {
        parts.push(`<div class="cmd-sec"><span>Recent</span><button type="button" class="cmd-clear-recents" data-clear-recents>Clear</button></div>`);
        for (const it of result.recents) {
          parts.push(commandRowHTML(it, { active: idx === activeIdx, idPrefix, index: idx, mac }));
          idx++;
        }
        if (visibleItems.length > result.recents.length) {
          const catTitle = result.effectiveCategory === 'all' ? 'All commands' : (CATEGORIES.find(c => c.id === result.effectiveCategory)?.label || 'Commands');
          parts.push(`<div class="cmd-sec"><span>${escapeHTML(catTitle)}</span></div>`);
        }
      }
      for (; idx < visibleItems.length; idx++) {
        parts.push(commandRowHTML(visibleItems[idx], { active: idx === activeIdx, idPrefix, index: idx, mac }));
      }
      listEl.innerHTML = parts.join('');
      statusEl.textContent = `${result.total} result${result.total === 1 ? '' : 's'}`;
      updateActiveDom();
    };

    input.addEventListener('input', () => {
      query = input.value;
      activeIdx = 0;
      renderList();
    });

    input.addEventListener('keydown', e => {
      const toggleChord = shortcuts?.getChord('command.open') || 'Mod+K';
      if (toggleChord && normalizeChord(e) === toggleChord) {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (visibleItems.length) { activeIdx = (activeIdx + 1) % visibleItems.length; updateActiveDom(); }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (visibleItems.length) { activeIdx = (activeIdx - 1 + visibleItems.length) % visibleItems.length; updateActiveDom(); }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        runSelected(visibleItems[activeIdx]);
      }
    });

    tabsEl.addEventListener('click', e => {
      const btn = e.target.closest('[data-cat]');
      if (!btn) return;
      activeCategory = btn.dataset.cat;
      // Strip leading category prefix if the user clicked a tab directly
      if (/^[$~/@>:]/.test(query.trim())) {
        query = query.trim().slice(1).trimStart();
        input.value = query;
      }
      activeIdx = 0;
      renderList();
      input.focus();
    });

    tabsEl.addEventListener('keydown', e => {
      const buttons = [...tabsEl.querySelectorAll('[data-cat]')];
      const at = buttons.indexOf(document.activeElement);
      if (at < 0) return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const next = buttons[(at + (e.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length];
        next.focus();
        next.click();
      }
    });

    listEl.addEventListener('click', e => {
      if (e.target.closest('[data-clear-recents]')) {
        engine.recents?.clear();
        activeIdx = 0;
        renderList();
        input.focus();
        return;
      }
      const row = e.target.closest('.cmd-row');
      if (!row) return;
      const i = +row.dataset.idx;
      activeIdx = i;
      runSelected(visibleItems[i]);
    });

    listEl.addEventListener('pointermove', e => {
      const row = e.target.closest('.cmd-row');
      if (!row) return;
      const i = +row.dataset.idx;
      if (i !== activeIdx) { activeIdx = i; updateActiveDom(); }
    });

    host.querySelector('[data-close]').onclick = () => onClose();
    host.querySelector('[data-open-shortcuts]')?.addEventListener('click', () => {
      mode = 'shortcuts';
      renderShell();
    });

    renderList();
    input.focus();
    input.setSelectionRange?.(input.value.length, input.value.length);
  };

  renderShell();

  return {
    setMode(next) { mode = next; renderShell(); },
    destroy() { shortcutEditor?.destroy(); shortcutEditor = null; },
  };
}

/**
 * Open the Command Search modal (Cmd/Ctrl+K).
 * Pressing Cmd/Ctrl+K again while already open closes it cleanly.
 */
export function openCommandPalette(options = {}) {
  if (activeDialog) {
    activeDialog.close();
    activeDialog = null;
    if (options.toggle) return null;
  }
  let mounted = null;
  const dlg = openDialog((d, close) => {
    d.classList.add('card', 'cmd-dialog');
    d.setAttribute('aria-label', 'Command search');
    mounted = mountCommandPalette(d, { ...options, onClose: item => { close(); options.onExecute?.(item); } });
  }, {
    width: 660,
    onClose() {
      mounted?.destroy();
      if (activeDialog === dlg) activeDialog = null;
      options.onClose?.();
    },
  });
  activeDialog = dlg;
  return dlg;
}
