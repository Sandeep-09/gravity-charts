// Pure HTML formatting helpers for Watchlist rows, group headers and summary bar (Node-testable, zero DOM/hub side effects).
import { icon } from '../../icons.js';
import { escapeHTML, fmtPrice, fmtSigned, fmtVol } from '../../util.js';
import { FLAG_LABELS } from '../../data/watchlist/state.js';

export function formatSummaryVolume(total, unit, byUnit) {
  if (unit === 'mixed') {
    const tip = Object.entries(byUnit || {}).map(([u, v]) => `${fmtVol(v)} ${u}`).join(' · ');
    return { text: 'Mixed', title: `Mixed units: ${tip}` };
  }
  if (total == null) return { text: '—', title: 'No volume received' };
  return {
    text: fmtVol(total),
    title: `${Math.round(total).toLocaleString('en-US')} ${unit || 'units'}`,
  };
}

export function renderRowCellHTML(col, row, { pinned, flag, note, stale }) {
  switch (col.id) {
    case 'pin':
      return `<span class="wl-cell wl-cell-center" role="cell"><button type="button" data-star aria-label="${pinned ? 'Unpin' : 'Pin'} ${escapeHTML(row.underlying)}" aria-pressed="${pinned}" class="wl-star${pinned ? ' on' : ''}">${pinned ? '★' : '☆'}</button></span>`;
    case 'flag':
      return `<span class="wl-cell wl-cell-center" role="cell"><button type="button" data-flag-btn aria-label="${flag ? `${FLAG_LABELS[flag]} flag on` : 'Flag'} ${escapeHTML(row.underlying)}" class="wl-flag-btn${flag ? ' has-flag' : ''}" title="${flag ? `${FLAG_LABELS[flag]} flag — click to change` : 'Set flag'}"><span class="wl-flag-dot${flag ? ` wl-flag-${flag}` : ''}"></span></button></span>`;
    case 'symbol': {
      const noteBadge = note ? `<span class="wl-note-dot" title="Note: ${escapeHTML(note.slice(0, 120))}" aria-label="Has note"></span>` : '';
      const subText = row.unavailable ? 'Not in directory' : (row.name || row.assetType || '');
      return `<span class="wl-cell wl-symbol" role="cell"><span class="wl-sym-top"><strong>${escapeHTML(row.underlying)}</strong>${noteBadge}</span><small>${escapeHTML(subText)}</small></span>`;
    }
    case 'ltp':
      return `<span class="wl-cell wl-price num${stale ? ' stale' : ''}" role="cell">${fmtPrice(row.ltp, row.decimals ?? 2)}</span>`;
    case 'chg': {
      const cls = row.chg > 0 ? 'up' : row.chg < 0 ? 'down' : '';
      const text = row.chg == null ? '—' : fmtSigned(row.chg, row.decimals ?? 2);
      return `<span class="wl-cell num ${cls}" role="cell">${text}</span>`;
    }
    case 'chgPct': {
      const cls = row.chgPct > 0 ? 'up' : row.chgPct < 0 ? 'down' : '';
      const approx = row.chgReference === 'broker_previous_session_close' ? '≈' : '';
      const text = row.chgPct == null ? '—' : `${approx}${row.chgPct > 0 ? '+' : ''}${row.chgPct.toFixed(2)}%`;
      return `<span class="wl-cell num ${cls}" role="cell">${text}</span>`;
    }
    case 'dayVolume': {
      const title = !row.volumeAvailable
        ? 'Volume unavailable for index'
        : row.dayVolume == null
          ? 'No volume received'
          : `${Math.round(row.dayVolume).toLocaleString('en-US')} ${row.quantityUnit || 'units'}`;
      return `<span class="wl-cell wl-volume num" role="cell" title="${escapeHTML(title)}">${row.volumeAvailable ? fmtVol(row.dayVolume) : '—'}</span>`;
    }
    case 'dayDelta': {
      const avail = row.volumeAvailable && row.flowCoverage !== 'unavailable' && row.dayDelta != null;
      const cls = avail ? (row.dayDelta > 0 ? 'up' : row.dayDelta < 0 ? 'down' : '') : 'muted';
      const est = row.flowCoverage === 'estimated' ? ' (estimate)' : '';
      const title = !row.volumeAvailable || row.flowCoverage === 'unavailable'
        ? 'Order flow unavailable'
        : row.dayDelta == null
          ? 'No delta captured'
          : `Captured delta: ${row.dayDelta > 0 ? '+' : ''}${fmtVol(row.dayDelta)} ${row.quantityUnit || ''}${est}`;
      const text = avail ? `${row.dayDelta > 0 ? '+' : ''}${fmtVol(row.dayDelta)}` : '—';
      return `<span class="wl-cell num ${cls}" role="cell" title="${escapeHTML(title)}">${text}</span>`;
    }
    case 'prevClose':
      return `<span class="wl-cell num muted" role="cell">${fmtPrice(row.prevClose, row.decimals ?? 2)}</span>`;
    case 'oi':
      return `<span class="wl-cell num muted" role="cell" title="${row.oi != null ? `${Math.round(row.oi).toLocaleString('en-US')} ${row.quantityUnit || ''}` : 'No open interest'}">${row.oi != null ? fmtVol(row.oi) : '—'}</span>`;
    case 'exchange':
      return `<span class="wl-cell wl-cell-left wl-cell-tag" role="cell">${escapeHTML(row.exchange || '—')}</span>`;
    case 'assetType':
      return `<span class="wl-cell wl-cell-left wl-cell-tag" role="cell">${escapeHTML(row.assetType || '—')}</span>`;
    case 'sector':
      return `<span class="wl-cell wl-cell-left wl-cell-tag" role="cell" title="${escapeHTML(row.sector || 'No sector metadata')}">${escapeHTML(row.sector || '—')}</span>`;
    case 'note': {
      const firstLine = (note || '').split('\n')[0];
      return `<span class="wl-cell wl-cell-left wl-cell-note" role="cell" title="${escapeHTML(note || '')}">${escapeHTML(firstLine || '—')}</span>`;
    }
    default:
      return `<span class="wl-cell" role="cell">—</span>`;
  }
}

export function renderGroupHeaderHTML(group) {
  const avg = group.stats?.avgChgPct;
  const avgCls = avg > 0 ? 'up' : avg < 0 ? 'down' : '';
  const avgText = avg != null ? `${avg > 0 ? '+' : ''}${avg.toFixed(2)}%` : '';
  const secControls = group.isCustomSection
    ? `<span class="wl-grp-actions">
        <button type="button" class="wl-mini-btn" data-sec-action="up" data-sec-id="${escapeHTML(group.sectionId)}" aria-label="Move section ${escapeHTML(group.label)} up" title="Move section up">↑</button>
        <button type="button" class="wl-mini-btn" data-sec-action="down" data-sec-id="${escapeHTML(group.sectionId)}" aria-label="Move section ${escapeHTML(group.label)} down" title="Move section down">↓</button>
        <button type="button" class="wl-mini-btn" data-sec-action="rename" data-sec-id="${escapeHTML(group.sectionId)}" aria-label="Rename section ${escapeHTML(group.label)}" title="Rename section">✎</button>
        <button type="button" class="wl-mini-btn" data-sec-action="delete" data-sec-id="${escapeHTML(group.sectionId)}" aria-label="Delete section ${escapeHTML(group.label)}" title="Delete section">×</button>
      </span>`
    : '';
  return `<div class="wl-group${group.collapsed ? ' collapsed' : ''}" role="row" aria-expanded="${!group.collapsed}" tabindex="0" data-group-key="${escapeHTML(group.key)}">
    <span class="wl-grp-chev" aria-hidden="true">${icon(group.collapsed ? 'chevron-right' : 'chevron-down', 12, 2)}</span>
    <strong class="wl-grp-title">${escapeHTML(group.label)}</strong>
    <span class="wl-grp-cnt">${group.count}</span>
    ${avgText ? `<span class="wl-grp-stat num ${avgCls}" title="Group average change %">${avgText}</span>` : ''}
    <span class="sp"></span>
    ${secControls}
  </div>`;
}

export function renderSummaryCellsHTML(columns, summary) {
  const vol = formatSummaryVolume(summary.totalVolume, summary.volumeUnit, summary.volumeByUnit);
  const delta = formatSummaryVolume(summary.totalDelta, summary.deltaUnit, summary.deltaByUnit);
  const oi = formatSummaryVolume(summary.totalOi, summary.oiUnit, summary.oiByUnit);

  return columns.map(col => {
    switch (col.id) {
      case 'pin':
        return `<span class="wl-sum-cell wl-cell-center num" role="cell" title="${summary.pinnedCount} pinned">${summary.pinnedCount || '—'}</span>`;
      case 'flag':
        return `<span class="wl-sum-cell wl-cell-center num" role="cell" title="${summary.flaggedCount} flagged">${summary.flaggedCount || '—'}</span>`;
      case 'symbol':
        return `<span class="wl-sum-cell wl-sum-main" role="cell"><strong>${summary.count}</strong><span class="wl-breadth num"><span class="up">▲${summary.advancers}</span> <span class="down">▼${summary.decliners}</span></span></span>`;
      case 'chgPct': {
        const cls = summary.avgChgPct > 0 ? 'up' : summary.avgChgPct < 0 ? 'down' : '';
        const txt = summary.avgChgPct == null ? '—' : `${summary.avgChgPct > 0 ? '+' : ''}${summary.avgChgPct.toFixed(2)}%`;
        return `<span class="wl-sum-cell num ${cls}" role="cell" title="Equal-weight average change %">${txt}</span>`;
      }
      case 'dayVolume':
        return `<span class="wl-sum-cell num" role="cell" title="${escapeHTML(vol.title)}">${escapeHTML(vol.text)}</span>`;
      case 'dayDelta': {
        const cls = summary.totalDelta > 0 ? 'up' : summary.totalDelta < 0 ? 'down' : '';
        const txt = summary.deltaUnit === 'mixed' ? 'Mixed' : summary.totalDelta == null ? '—' : `${summary.totalDelta > 0 ? '+' : ''}${fmtVol(summary.totalDelta)}`;
        return `<span class="wl-sum-cell num ${cls}" role="cell" title="${escapeHTML(delta.title)}">${escapeHTML(txt)}</span>`;
      }
      case 'oi':
        return `<span class="wl-sum-cell num" role="cell" title="${escapeHTML(oi.title)}">${escapeHTML(oi.text)}</span>`;
      case 'note':
        return `<span class="wl-sum-cell wl-cell-left num" role="cell">${summary.notedCount ? `${summary.notedCount} notes` : '—'}</span>`;
      default:
        return `<span class="wl-sum-cell" role="cell"></span>`;
    }
  }).join('');
}
