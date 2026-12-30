// Column picker popover: show/hide columns, drag-and-drop reordering, keyboard up/down, and reset.
import { icon } from '../../icons.js';
import { escapeHTML } from '../../util.js';
import { openPopover } from '../popover.js';
import {
  COLUMN_BY_ID,
  moveColumnBy,
  reorderColumns,
  resetColumns,
  setColumnVisible,
} from '../../data/watchlist/state.js';

export function openColumnsPopover(anchor, { getState, onChange }) {
  return openPopover(anchor, (el) => {
    el.classList.add('wl-pop', 'wl-cols-pop');
    let dragId = null;

    const draw = () => {
      const state = getState();
      el.innerHTML = `<div class="wl-pop-head">
          <span>Columns</span>
          <button type="button" class="wl-link-btn" data-reset-cols>Reset</button>
        </div>
        <div class="wl-pop-hint">Drag rows or column headers to reorder. Drag header edges to resize.</div>
        <div class="wl-col-list" role="list">
          ${state.columns.map((col, idx) => {
            const def = COLUMN_BY_ID[col.id];
            if (!def) return '';
            const isFirst = idx === 0;
            const isLast = idx === state.columns.length - 1;
            return `<div class="wl-col-item" role="listitem" draggable="true" data-col-id="${escapeHTML(col.id)}">
              <span class="wl-grip" aria-hidden="true" title="Drag to reorder">${icon('grip-vertical', 12, 1.8)}</span>
              <label class="wl-col-check">
                <input type="checkbox" data-col-toggle="${escapeHTML(col.id)}" ${col.visible ? 'checked' : ''} ${def.required ? 'disabled' : ''}>
                <span>${escapeHTML(def.title)}</span>
              </label>
              <span class="wl-col-w">${col.width}px</span>
              <span class="wl-col-arrows">
                <button type="button" class="wl-mini-btn" data-col-move="${escapeHTML(col.id)}" data-dir="-1" ${isFirst ? 'disabled' : ''} aria-label="Move ${escapeHTML(def.title)} up" title="Move up">↑</button>
                <button type="button" class="wl-mini-btn" data-col-move="${escapeHTML(col.id)}" data-dir="1" ${isLast ? 'disabled' : ''} aria-label="Move ${escapeHTML(def.title)} down" title="Move down">↓</button>
              </span>
            </div>`;
          }).join('')}
        </div>`;

      el.querySelector('[data-reset-cols]').onclick = () => {
        onChange(resetColumns(getState()));
        draw();
      };

      for (const cb of el.querySelectorAll('[data-col-toggle]')) {
        cb.onchange = () => {
          onChange(setColumnVisible(getState(), cb.dataset.colToggle, cb.checked));
          draw();
        };
      }

      for (const btn of el.querySelectorAll('[data-col-move]')) {
        btn.onclick = () => {
          const id = btn.dataset.colMove;
          const dir = Number(btn.dataset.dir);
          onChange(moveColumnBy(getState(), id, dir));
          draw();
          el.querySelector(`[data-col-move="${CSS.escape(id)}"][data-dir="${dir}"]`)?.focus();
        };
      }

      for (const item of el.querySelectorAll('.wl-col-item')) {
        const colId = item.dataset.colId;
        item.ondragstart = e => {
          dragId = colId;
          item.classList.add('dragging');
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', colId);
          }
        };
        item.ondragend = () => {
          dragId = null;
          item.classList.remove('dragging');
          for (const x of el.querySelectorAll('.wl-col-item.drag-over')) x.classList.remove('drag-over');
        };
        item.ondragover = e => {
          if (!dragId || dragId === colId) return;
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
          item.classList.add('drag-over');
        };
        item.ondragleave = () => item.classList.remove('drag-over');
        item.ondrop = e => {
          e.preventDefault();
          item.classList.remove('drag-over');
          const from = dragId || e.dataTransfer?.getData('text/plain');
          if (from && from !== colId) {
            onChange(reorderColumns(getState(), from, colId));
            draw();
          }
        };
      }
    };

    draw();
  }, { align: 'right' });
}
