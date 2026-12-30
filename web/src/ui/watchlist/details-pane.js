// Symbol Details drawer: quote summary, contract specs, pin/flag/section/list actions, and inline note editor.
import { icon } from '../../icons.js';
import { escapeHTML, fmtPrice, fmtVol, fmtSigned } from '../../util.js';
import { hhmm, isNseFutures, nseClose } from '../../data/nse-hours.js';
import {
  FLAG_COLORS,
  FLAG_LABELS,
  MAX_NOTE_LENGTH,
  getSectionBucket,
  isBuiltinList,
} from '../../data/watchlist/state.js';

function formatAge(ageMs) {
  if (!Number.isFinite(ageMs)) return 'Awaiting quote';
  if (ageMs < 5000) return 'Fresh (<5s)';
  if (ageMs < 60000) return `${Math.round(ageMs / 1000)}s ago`;
  if (ageMs < 3600000) return `Stale (${Math.round(ageMs / 60000)}m ago)`;
  return `Stale (${Math.round(ageMs / 3600000)}h ago)`;
}

function formatSession(row, now) {
  if (row.session?.open && row.session?.close) {
    const tzShort = row.session.tz === 'Asia/Kolkata' ? 'IST' : row.session.tz === 'America/New_York' ? 'ET' : (row.session.tz || '');
    return `${row.session.open}–${row.session.close}${tzShort ? ' ' + tzShort : ''}`;
  }
  if (row.exchange === 'NSE' || row.provider === 'Dhan') {
    const date = new Date(now + 19800000).toISOString().slice(0, 10);
    const closeMin = nseClose(date, isNseFutures({ kind: row.kind, root: row.id }));
    return `09:15–${hhmm(closeMin)} IST`;
  }
  return '—';
}

function formatVolumeCell(row) {
  if (!row.volumeAvailable) return 'Unavailable (index)';
  if (row.dayVolume == null) return '—';
  const unit = row.quantityUnit || 'units';
  return `${fmtVol(row.dayVolume)} ${unit}`;
}

function formatDeltaCell(row) {
  if (!row.volumeAvailable || row.flowCoverage === 'unavailable') return 'Unavailable';
  if (row.dayDelta == null) return '—';
  const sign = row.dayDelta > 0 ? '+' : '';
  const est = row.flowCoverage === 'estimated' ? ' (est.)' : '';
  return `${sign}${fmtVol(row.dayDelta)}${est}`;
}

function formatChangeText(row) {
  if (row.chgPct == null && row.chg == null) return '—';
  const approx = row.chgReference === 'broker_previous_session_close' ? '≈' : '';
  const absPart = row.chg != null ? fmtSigned(row.chg, row.decimals ?? 2) : '';
  const pctPart = row.chgPct != null ? `${approx}${row.chgPct > 0 ? '+' : ''}${row.chgPct.toFixed(2)}%` : '';
  if (absPart && pctPart) return `${absPart} (${pctPart})`;
  return pctPart || absPart;
}

export class SymbolDetailsPane {
  constructor(host, handlers) {
    this.host = host;
    this.handlers = handlers;
    this.renderedKey = null;
    this.currentId = null;
  }

  focusNote() {
    const ta = this.host.querySelector('.wl-det-note');
    if (ta) {
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }
  }

  render({ row, state, quoteAgeMs = Infinity, now = Date.now() }) {
    if (!row) {
      if (this.renderedKey !== '__none__') {
        this.renderedKey = '__none__';
        this.currentId = null;
        this.host.classList.add('hidden');
        this.host.innerHTML = '';
      }
      return;
    }
    this.host.classList.remove('hidden');

    const open = state.detailsOpen !== false;
    const pinned = state.pins.includes(row.id);
    const flag = state.flags[row.id] || null;
    const note = state.notes[row.id] || '';
    const listId = state.activeListId;
    const bucket = getSectionBucket(state, listId);
    const sectionId = bucket.sectionOf[row.id] || '';
    const customLists = state.lists;
    const isCustomActive = !isBuiltinList(listId);
    const memberLists = customLists.filter(l => l.symbols.includes(row.id)).length;

    const structureKey = JSON.stringify({
      open,
      id: row.id,
      listId,
      isCustomActive,
      pinned,
      flag,
      sectionId,
      sections: bucket.sections,
      memberLists,
      customCount: customLists.length,
      unavailable: row.unavailable,
      sector: row.sector,
      exchange: row.exchange,
      assetType: row.assetType,
    });

    if (structureKey !== this.renderedKey) {
      this.renderedKey = structureKey;
      const switchedSymbol = this.currentId !== row.id;
      this.currentId = row.id;
      this.renderStructure({ row, open, pinned, flag, note, bucket, sectionId, memberLists, isCustomActive, switchedSymbol });
    } else if (open) {
      // Preserve note focus/caret while syncing external note changes (e.g. import).
      const ta = this.host.querySelector('.wl-det-note');
      if (ta && document.activeElement !== ta && ta.value !== note) {
        ta.value = note;
        const cnt = this.host.querySelector('.wl-det-note-count');
        if (cnt) cnt.textContent = `${note.length}/${MAX_NOTE_LENGTH}`;
      }
    }

    this.updateLiveQuote({ row, quoteAgeMs, now, open });
  }

  renderStructure({ row, open, pinned, flag, note, bucket, sectionId, memberLists, isCustomActive }) {
    if (!open) {
      this.host.innerHTML = `<div class="wl-det-bar">
        <button type="button" class="wl-det-toggle" data-det-toggle aria-expanded="false">
          ${icon('chevron-down', 12, 2)}
          <span>Details · <strong>${escapeHTML(row.underlying)}</strong></span>
          <span class="wl-det-bar-quote" data-det-bar-quote></span>
        </button>
        <button type="button" class="wl-mini-btn" data-det-open title="Open on active chart">Chart</button>
      </div>`;
      this.host.querySelector('[data-det-toggle]').onclick = () => this.handlers.onToggleOpen(true);
      this.host.querySelector('[data-det-open]').onclick = e => this.handlers.onOpenChart(row.id, e.shiftKey);
      return;
    }

    const badges = [
      `<span class="wl-badge">${escapeHTML(row.assetType)}</span>`,
      row.exchange ? `<span class="wl-badge">${escapeHTML(row.exchange)}</span>` : '',
      row.sector ? `<span class="wl-badge wl-badge-sector">${escapeHTML(row.sector)}</span>` : '',
    ].filter(Boolean).join('');

    const sectionOptions = [
      `<option value="">Unsectioned</option>`,
      ...bucket.sections.map(s => `<option value="${escapeHTML(s.id)}"${s.id === sectionId ? ' selected' : ''}>${escapeHTML(s.name)}</option>`),
      `<option value="__new__">+ New section…</option>`,
    ].join('');

    this.host.innerHTML = `<div class="wl-det-head">
        <div class="wl-det-title">
          <div class="wl-det-symline">
            <strong>${escapeHTML(row.underlying)}</strong>
            ${row.symbol && row.symbol !== row.underlying ? `<span class="wl-det-contract">${escapeHTML(row.symbol)}</span>` : ''}
            ${badges}
          </div>
          <div class="wl-det-name">${escapeHTML(row.name || '')}</div>
        </div>
        <button type="button" class="wl-icon-btn" data-det-toggle aria-expanded="true" aria-label="Collapse symbol details" title="Collapse details">${icon('chevron-down', 13, 2)}</button>
      </div>
      <div class="wl-det-quote" data-det-quote>
        <span class="wl-det-ltp" data-det-ltp>—</span>
        <span class="wl-det-chg" data-det-chg>—</span>
        <span class="wl-det-age" data-det-age></span>
      </div>
      <div class="wl-det-actions">
        <button type="button" class="wl-act-btn wl-act-primary" data-det-open ${row.unavailable ? 'disabled title="Symbol is not in the active directory"' : 'title="Open on active chart"'}>Open chart</button>
        <button type="button" class="wl-act-btn" data-det-newtab ${row.unavailable ? 'disabled' : ''} title="Open in another chart tab">New tab</button>
        <button type="button" class="wl-act-btn${pinned ? ' on' : ''}" data-det-pin aria-pressed="${pinned}" title="${pinned ? 'Unpin' : 'Pin'}">${pinned ? '★ Pinned' : '☆ Pin'}</button>
        <button type="button" class="wl-act-btn" data-det-lists title="Add or remove from watchlists">Lists${memberLists ? ` (${memberLists})` : ''}</button>
        ${isCustomActive ? '<button type="button" class="wl-act-btn" data-det-remove title="Remove from this watchlist">Remove</button>' : ''}
      </div>
      <div class="wl-det-org">
        <div class="wl-det-flags" role="group" aria-label="Flag colour for ${escapeHTML(row.underlying)}">
          ${FLAG_COLORS.map(c => `<button type="button" class="wl-flag-swatch wl-flag-${c}${flag === c ? ' on' : ''}" data-det-flag="${c}" aria-label="${FLAG_LABELS[c]} flag" aria-pressed="${flag === c}" title="${FLAG_LABELS[c]} flag"></button>`).join('')}
          ${flag ? `<button type="button" class="wl-mini-btn" data-det-flag="" aria-label="Clear flag" title="Clear flag">×</button>` : ''}
        </div>
        <label class="wl-det-sec-wrap">
          <span>Section</span>
          <select class="wl-select wl-det-sec" aria-label="Assign section for ${escapeHTML(row.underlying)}">${sectionOptions}</select>
        </label>
      </div>
      <div class="wl-det-grid" data-det-grid></div>
      <div class="wl-det-note-wrap">
        <div class="wl-det-note-head">
          <label for="wl-det-note-${escapeHTML(row.id)}">Note</label>
          <span class="wl-det-note-count">${note.length}/${MAX_NOTE_LENGTH}</span>
          ${note ? `<button type="button" class="wl-link-btn" data-det-clear-note>Clear</button>` : ''}
        </div>
        <textarea id="wl-det-note-${escapeHTML(row.id)}" class="wl-det-note" rows="2" maxlength="${MAX_NOTE_LENGTH}" placeholder="Add note for ${escapeHTML(row.underlying)}…">${escapeHTML(note)}</textarea>
      </div>`;

    this.host.querySelector('[data-det-toggle]').onclick = () => this.handlers.onToggleOpen(false);
    this.host.querySelector('[data-det-open]').onclick = e => this.handlers.onOpenChart(row.id, e.shiftKey);
    this.host.querySelector('[data-det-newtab]').onclick = () => this.handlers.onOpenChart(row.id, true);
    this.host.querySelector('[data-det-pin]').onclick = () => this.handlers.onTogglePin(row.id);
    this.host.querySelector('[data-det-lists]').onclick = e => this.handlers.onOpenLists(e.currentTarget, row);
    const rmBtn = this.host.querySelector('[data-det-remove]');
    if (rmBtn) rmBtn.onclick = () => this.handlers.onRemoveFromList?.(row.id);

    for (const btn of this.host.querySelectorAll('[data-det-flag]')) {
      btn.onclick = () => {
        const chosen = btn.dataset.detFlag || null;
        this.handlers.onSetFlag(row.id, chosen === flag ? null : chosen);
      };
    }

    const secSelect = this.host.querySelector('.wl-det-sec');
    secSelect.onchange = () => {
      if (secSelect.value === '__new__') {
        secSelect.value = sectionId;
        this.handlers.onCreateSectionForSymbol(row.id);
        return;
      }
      this.handlers.onAssignSection(row.id, secSelect.value || null);
    };

    const ta = this.host.querySelector('.wl-det-note');
    const countEl = this.host.querySelector('.wl-det-note-count');
    ta.oninput = () => {
      if (countEl) countEl.textContent = `${ta.value.length}/${MAX_NOTE_LENGTH}`;
      this.handlers.onSetNote(row.id, ta.value);
    };
    const clearBtn = this.host.querySelector('[data-det-clear-note]');
    if (clearBtn) {
      clearBtn.onclick = () => {
        ta.value = '';
        if (countEl) countEl.textContent = `0/${MAX_NOTE_LENGTH}`;
        this.handlers.onSetNote(row.id, '');
      };
    }
  }

  updateLiveQuote({ row, quoteAgeMs, now, open }) {
    const ltpText = fmtPrice(row.ltp, row.decimals ?? 2);
    const chgText = formatChangeText(row);
    const chgCls = row.chgPct > 0 ? 'up' : row.chgPct < 0 ? 'down' : '';

    if (!open) {
      const barQuote = this.host.querySelector('[data-det-bar-quote]');
      if (barQuote) {
        barQuote.innerHTML = `<span class="num">${escapeHTML(ltpText)}</span> <span class="num ${chgCls}">${escapeHTML(row.chgPct != null ? `${row.chgPct > 0 ? '+' : ''}${row.chgPct.toFixed(2)}%` : '—')}</span>`;
      }
      return;
    }

    const ltpEl = this.host.querySelector('[data-det-ltp]');
    const chgEl = this.host.querySelector('[data-det-chg]');
    const ageEl = this.host.querySelector('[data-det-age]');
    if (ltpEl) {
      ltpEl.textContent = ltpText;
      ltpEl.className = `wl-det-ltp num${quoteAgeMs > 60000 ? ' stale' : ''}`;
    }
    if (chgEl) {
      chgEl.textContent = chgText;
      chgEl.className = `wl-det-chg num ${chgCls}`;
      chgEl.title = row.chgReference === 'broker_previous_session_close'
        ? 'Change uses last available previous-session broker candle'
        : '';
    }
    if (ageEl) {
      ageEl.textContent = formatAge(quoteAgeMs);
      ageEl.className = `wl-det-age${quoteAgeMs > 60000 ? ' stale' : ''}`;
    }

    const grid = this.host.querySelector('[data-det-grid]');
    if (!grid) return;

    const specs = [
      ['Prev close', fmtPrice(row.prevClose, row.decimals ?? 2)],
      ['Volume', formatVolumeCell(row)],
      ['Delta', formatDeltaCell(row)],
      row.oi != null ? ['Open int.', `${fmtVol(row.oi)} ${row.quantityUnit || 'units'}`] : null,
      ['Tick', row.tick != null ? String(row.tick) : '—'],
      row.pointValue != null ? ['Pt value', `$${row.pointValue}`] : (row.lotSize != null ? ['Lot size', String(row.lotSize)] : null),
      ['Book / Flow', row.kind === 'INDEX'
        ? 'Price only'
        : `${row.depthLevels != null ? `${row.depthLevels} lvl` : '—'} · ${row.flowCoverage === 'estimated' ? 'estimate' : row.flowCoverage}`],
      ['Session', formatSession(row, now)],
    ].filter(Boolean);

    grid.innerHTML = specs.map(([label, value]) => `<div class="wl-det-kv"><span>${escapeHTML(label)}</span><strong class="num">${escapeHTML(value)}</strong></div>`).join('');
  }
}
