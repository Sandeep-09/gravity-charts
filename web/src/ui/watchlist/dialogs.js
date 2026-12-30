// Watchlist popovers and dialogs: list switcher, flag picker, symbol list membership, add symbols, prompt, and import/export.
import { icon } from '../../icons.js';
import { escapeHTML, fmtPrice } from '../../util.js';
import { openPopover, openDialog, sec, sep, item, toast } from '../popover.js';
import {
  FLAG_COLORS,
  FLAG_LABELS,
  MAX_NAME_LENGTH,
  allListsMeta,
  getListById,
  isBuiltinList,
} from '../../data/watchlist/state.js';
import { parseWatchlistImport } from '../../data/watchlist/io.js';

export function downloadTextFile(filename, content, mimeType = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function openListMenu(anchor, {
  align = 'left',
  state,
  catalogCount,
  cashCount,
  onSelectList,
  onNewList,
  onRenameList,
  onDuplicateList,
  onDeleteList,
  onAddSection,
  onAddSymbols,
  onImport,
  onExportJSON,
  onExportAllJSON,
  onExportCSV,
}) {
  const active = getListById(state, state.activeListId);
  const isCustom = !isBuiltinList(active.id);
  const g = name => `<span class="mi-glyph">${icon(name, 14, 1.7)}</span>`;

  return openPopover(anchor, (el, close) => {
    el.classList.add('wl-pop', 'wl-list-pop');
    sec(el, 'Watchlists');
    for (const meta of allListsMeta(state)) {
      const cnt = meta.id === 'all' ? catalogCount : meta.id === 'fno-cash' ? cashCount : meta.count;
      item(el, {
        label: escapeHTML(meta.name),
        sel: meta.id === state.activeListId,
        check: meta.id === state.activeListId,
        right: `<span class="wl-pop-cnt">${cnt}</span>`,
        onClick: () => { close(); onSelectList(meta.id); },
      });
    }
    sep(el);
    sec(el, 'Manage');
    item(el, { label: 'New watchlist…', ic: g('list-plus'), onClick: () => { close(); onNewList(); } });
    item(el, { label: 'Duplicate current list', ic: g('layers'), onClick: () => { close(); onDuplicateList(); } });
    item(el, { label: 'Rename list…', ic: g('pencil'), disabled: !isCustom, onClick: () => { close(); onRenameList(); } });
    item(el, { label: 'Delete list', ic: g('trash-2'), disabled: !isCustom, onClick: () => { close(); onDeleteList(); } });
    sep(el);
    item(el, { label: 'Add section…', ic: g('rows-3'), onClick: () => { close(); onAddSection(); } });
    item(el, {
      label: isCustom ? 'Add symbols to list…' : 'Add symbols (custom lists only)',
      ic: g('plus'),
      disabled: !isCustom,
      onClick: () => { close(); onAddSymbols(); },
    });
    sep(el);
    sec(el, 'File');
    item(el, { label: 'Import from file…', ic: g('arrow-up-from-line'), onClick: () => { close(); onImport(); } });
    item(el, { label: 'Export active list (JSON)', ic: g('code-xml'), onClick: () => { close(); onExportJSON(); } });
    item(el, { label: 'Export all lists & notes (JSON)', ic: g('book-text'), onClick: () => { close(); onExportAllJSON(); } });
    item(el, { label: 'Export active list (CSV)', ic: g('scroll-text'), onClick: () => { close(); onExportCSV(); } });
  }, { align });
}

export function openFlagPopover(anchor, { currentFlag, symbolLabel, onSelect }) {
  return openPopover(anchor, (el, close) => {
    el.classList.add('wl-pop', 'wl-flag-pop');
    el.innerHTML = `<div class="wl-pop-head"><span>Flag · ${escapeHTML(symbolLabel)}</span></div>
      <div class="wl-flag-grid">
        ${FLAG_COLORS.map(c => `<button type="button" class="wl-flag-choice${currentFlag === c ? ' on' : ''}" data-flag="${c}">
          <span class="wl-flag-dot wl-flag-${c}"></span>
          <span>${FLAG_LABELS[c]}</span>
        </button>`).join('')}
      </div>
      ${currentFlag ? '<button type="button" class="wl-flag-clear" data-flag="">Clear flag</button>' : ''}`;
    for (const btn of el.querySelectorAll('[data-flag]')) {
      btn.onclick = () => {
        onSelect(btn.dataset.flag || null);
        close();
      };
    }
  }, { align: 'left' });
}

export function openSymbolListsPopover(anchor, { state, symbolId, symbolLabel, onToggleMembership, onCreateListWithSymbol }) {
  return openPopover(anchor, (el, close) => {
    el.classList.add('wl-pop', 'wl-sym-lists-pop');
    const draw = () => {
      const s = state();
      el.innerHTML = `<div class="wl-pop-head"><span>Lists · ${escapeHTML(symbolLabel)}</span></div>
        ${s.lists.length
          ? `<div class="wl-col-list">${s.lists.map(l => {
              const member = l.symbols.includes(symbolId);
              return `<label class="wl-col-item wl-col-check">
                <input type="checkbox" data-list-member="${escapeHTML(l.id)}" ${member ? 'checked' : ''}>
                <span class="grow">${escapeHTML(l.name)}</span>
                <span class="wl-pop-cnt">${l.symbols.length}</span>
              </label>`;
            }).join('')}</div>`
          : '<div class="wl-pop-hint">No custom watchlists yet.</div>'}
        <button type="button" class="wl-flag-clear" data-new-with-sym>+ New list with ${escapeHTML(symbolLabel)}</button>`;

      for (const cb of el.querySelectorAll('[data-list-member]')) {
        cb.onchange = () => {
          onToggleMembership(cb.dataset.listMember, symbolId, cb.checked);
          draw();
        };
      }
      el.querySelector('[data-new-with-sym]').onclick = () => {
        close();
        onCreateListWithSymbol(symbolId, symbolLabel);
      };
    };
    draw();
  }, { align: 'right' });
}

export function openPromptDialog({ title, label, value = '', placeholder = '', submitLabel = 'Save', extraHTML = '', onSubmit }) {
  return openDialog((dlg, close) => {
    dlg.classList.add('card', 'wl-dlg');
    dlg.innerHTML = `<div class="dlg-head"><span>${escapeHTML(title)}</span><span class="sp"></span><button type="button" data-close aria-label="Close">${icon('x', 16, 1.8)}</button></div>
      <form class="wl-dlg-form">
        <label class="wl-dlg-field">
          <span>${escapeHTML(label)}</span>
          <input type="text" data-autofocus maxlength="${MAX_NAME_LENGTH}" value="${escapeHTML(value)}" placeholder="${escapeHTML(placeholder)}" required>
        </label>
        ${extraHTML}
        <div class="dlg-foot">
          <button type="button" class="btn" data-close>Cancel</button>
          <button type="submit" class="btn primary">${escapeHTML(submitLabel)}</button>
        </div>
      </form>`;
    for (const b of dlg.querySelectorAll('[data-close]')) b.onclick = close;
    const form = dlg.querySelector('form');
    const input = form.querySelector('input[type="text"]');
    form.onsubmit = e => {
      e.preventDefault();
      const val = input.value.trim();
      if (!val) return;
      onSubmit(val, form);
      close();
    };
  }, { width: 380 });
}

export function openNewListDialog({ filteredCount, pinnedCount, onCreate }) {
  const extraHTML = `<fieldset class="wl-dlg-radios">
    <legend>Initial symbols</legend>
    <label><input type="radio" name="seed" value="empty" checked> Empty list</label>
    <label><input type="radio" name="seed" value="filtered"> Current view (${filteredCount})</label>
    <label><input type="radio" name="seed" value="pinned"> Pinned symbols (${pinnedCount})</label>
  </fieldset>`;
  return openPromptDialog({
    title: 'New watchlist',
    label: 'List name',
    placeholder: 'e.g. Swing leaders',
    submitLabel: 'Create list',
    extraHTML,
    onSubmit: (name, form) => {
      const seed = form.querySelector('input[name="seed"]:checked')?.value || 'empty';
      onCreate(name, seed);
    },
  });
}

export function openAddSymbolsDialog({ list, catalogRows, onToggleSymbol }) {
  return openDialog((dlg, close) => {
    dlg.classList.add('card', 'wl-dlg');
    const memberSet = new Set(list.symbols);
    const secOptions = list.sections.length
      ? `<select class="wl-select" data-add-sec aria-label="Target section"><option value="">Unsectioned</option>${list.sections.map(s => `<option value="${escapeHTML(s.id)}">${escapeHTML(s.name)}</option>`).join('')}</select>`
      : '';
    dlg.innerHTML = `<div class="dlg-head"><span>Add symbols · ${escapeHTML(list.name)}</span><span class="sp"></span><button type="button" data-close aria-label="Close">${icon('x', 16, 1.8)}</button></div>
      <div class="wl-dlg-search-row">
        <input type="search" class="wl-search" data-autofocus placeholder="Search symbol, company, venue or sector" aria-label="Search symbols to add">
        ${secOptions}
      </div>
      <div class="wl-dlg-list" role="list"></div>
      <div class="dlg-foot"><span class="wl-dlg-meta"></span><span class="sp"></span><button type="button" class="btn primary" data-close>Done</button></div>`;
    for (const b of dlg.querySelectorAll('[data-close]')) b.onclick = close;
    const inp = dlg.querySelector('input[type="search"]');
    const secSel = dlg.querySelector('[data-add-sec]');
    const listEl = dlg.querySelector('.wl-dlg-list');
    const metaEl = dlg.querySelector('.wl-dlg-meta');

    const renderList = () => {
      const q = inp.value.trim().toLowerCase();
      const matches = catalogRows.filter(r => !q || `${r.underlying} ${r.symbol} ${r.name} ${r.exchange || ''} ${r.sector || ''}`.toLowerCase().includes(q)).slice(0, 80);
      metaEl.textContent = `${memberSet.size} in list · showing ${matches.length} of ${catalogRows.length}`;
      listEl.innerHTML = matches.map(r => {
        const has = memberSet.has(r.id);
        return `<div class="wl-add-row" role="listitem">
          <div class="wl-add-info">
            <strong>${escapeHTML(r.underlying)}</strong>
            <span>${escapeHTML(r.name || '')}</span>
            <small>${escapeHTML([r.assetType, r.exchange, r.sector].filter(Boolean).join(' · '))}</small>
          </div>
          <span class="wl-add-px num">${fmtPrice(r.ltp, r.decimals ?? 2)}</span>
          <button type="button" class="wl-act-btn${has ? ' on' : ''}" data-pick="${escapeHTML(r.id)}">${has ? 'Added ✓' : '+ Add'}</button>
        </div>`;
      }).join('') || '<div class="wl-pop-hint">No matching symbols in the directory.</div>';

      for (const btn of listEl.querySelectorAll('[data-pick]')) {
        btn.onclick = () => {
          const id = btn.dataset.pick;
          const add = !memberSet.has(id);
          if (add) memberSet.add(id);
          else memberSet.delete(id);
          onToggleSymbol(id, add, secSel?.value || null);
          renderList();
        };
      }
    };
    inp.oninput = renderList;
    renderList();
  }, { width: 520 });
}

export function openImportDialog({ catalogRows, onImport }) {
  return openDialog((dlg, close) => {
    dlg.classList.add('card', 'wl-dlg');
    let parsed = null;
    let filename = '';
    dlg.innerHTML = `<div class="dlg-head"><span>Import watchlist</span><span class="sp"></span><button type="button" data-close aria-label="Close">${icon('x', 16, 1.8)}</button></div>
      <div class="wl-dlg-form">
        <div class="wl-import-file-row">
          <input type="file" accept=".json,.csv,.txt,application/json,text/csv,text/plain" class="wl-file-input" aria-label="Choose watchlist file">
          <span class="wl-pop-hint">Supports Gravity JSON, CSV (Symbol, Section, Flag, Note), or plain symbol text with ###Section headers.</span>
        </div>
        <label class="wl-dlg-field">
          <span>Or paste watchlist content</span>
          <textarea class="wl-import-text" rows="6" placeholder="###Leaders&#10;RELIANCE&#10;TCS&#10;NQ"></textarea>
        </label>
        <label class="wl-col-check wl-import-cols-opt hidden">
          <input type="checkbox" data-apply-cols>
          <span>Also restore column layout from JSON file</span>
        </label>
        <div class="wl-import-status" role="status">Choose a file or paste symbols to preview.</div>
        <div class="dlg-foot">
          <button type="button" class="btn" data-close>Cancel</button>
          <button type="button" class="btn primary" data-do-import disabled>Import</button>
        </div>
      </div>`;

    for (const b of dlg.querySelectorAll('[data-close]')) b.onclick = close;
    const fileInput = dlg.querySelector('.wl-file-input');
    const ta = dlg.querySelector('.wl-import-text');
    const status = dlg.querySelector('.wl-import-status');
    const colsOpt = dlg.querySelector('.wl-import-cols-opt');
    const colsCb = dlg.querySelector('[data-apply-cols]');
    const importBtn = dlg.querySelector('[data-do-import]');

    const evaluate = () => {
      const text = ta.value;
      if (!text.trim()) {
        parsed = null;
        status.className = 'wl-import-status';
        status.textContent = 'Choose a file or paste symbols to preview.';
        colsOpt.classList.add('hidden');
        importBtn.disabled = true;
        return;
      }
      parsed = parseWatchlistImport(text, { filename, catalogRows });
      if (!parsed.ok) {
        status.className = 'wl-import-status error';
        status.textContent = parsed.error;
        colsOpt.classList.add('hidden');
        importBtn.disabled = true;
        return;
      }
      const s = parsed.summary;
      const parts = [
        `${s.lists} ${s.lists === 1 ? 'list' : 'lists'}`,
        `${s.symbols} ${s.symbols === 1 ? 'symbol' : 'symbols'}`,
        s.sections ? `${s.sections} ${s.sections === 1 ? 'section' : 'sections'}` : '',
        s.pins ? `${s.pins} pinned` : '',
        s.flags ? `${s.flags} flagged` : '',
        s.notes ? `${s.notes} notes` : '',
      ].filter(Boolean);
      status.className = 'wl-import-status ok';
      status.textContent = `Ready (${parsed.format.toUpperCase()}): ${parts.join(' · ')}`;
      colsOpt.classList.toggle('hidden', !parsed.columns);
      importBtn.disabled = false;
    };

    fileInput.onchange = async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      filename = file.name;
      try {
        ta.value = await file.text();
        evaluate();
      } catch {
        status.className = 'wl-import-status error';
        status.textContent = 'Could not read the selected file.';
      }
    };
    ta.oninput = evaluate;
    importBtn.onclick = () => {
      if (!parsed?.ok) return;
      onImport(parsed, { applyColumns: Boolean(colsCb.checked) });
      toast(`Imported ${parsed.summary.symbols} symbols across ${parsed.summary.lists || 1} list(s).`, 3500);
      close();
    };
  }, { width: 480 });
}
