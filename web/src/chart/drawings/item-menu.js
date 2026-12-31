// The ⋯ menu of the quick bar: everything that is not a style.
import { item, sec, sep, toggleItem, toast } from '../../ui/popover.js';
import { escapeHTML, tfLabel } from '../../util.js';
import { toolDef, STATS_TOOLS } from './types.js';
import { SCOPES, scopeOf } from './scope.js';
import { canReverse } from './transfer.js';

export function buildItemMenu(el, close, m, it) {
  const run = fn => () => { close(); fn(); };
  el.classList.add('draw-item-menu');
  item(el, { label: 'Copy', kbd: ['⌘', 'C'], onClick: run(() => m.copy(it)) });
  item(el, { label: 'Duplicate', kbd: ['⌘', 'D'], onClick: run(() => m.duplicate(it)) });
  (m.app.charts || []).forEach((ch, i) => {
    if (ch !== m.ch) item(el, { label: `Copy to chart ${i + 1} · ${escapeHTML(ch.s.root.replace(/^EQ:/, ''))} ${tfLabel(ch.s.tf)}`, onClick: run(() => m.copyTo(ch, it)) });
  });
  sep(el);
  for (const [where, label] of [['front', 'Bring to front'], ['forward', 'Bring forward'], ['backward', 'Send backward'], ['back', 'Send behind']]) {
    const at = m.items.indexOf(it), up = where === 'front' || where === 'forward';
    item(el, { label, disabled: at === (up ? m.items.length - 1 : 0), onClick: run(() => m.order(it, where)) });
  }
  const stats = STATS_TOOLS.has(toolDef(it.type)?.baseId || it.baseId || it.type);
  if (stats || canReverse(it)) sep(el);
  if (canReverse(it)) item(el, { label: it.type === 'longPosition' ? 'Reverse to short' : 'Reverse to long', disabled: it.locked || m.app.lockDrawings, onClick: run(() => m.reverse(it)) });
  if (stats) toggleItem(el, { label: 'Price, ticks and bars', on: !!it.stats, onChange: () => m.toggleStats(it) });
  sep(el);
  sec(el, 'Show on');
  for (const [id, label] of SCOPES) {
    const on = scopeOf(it) === id;
    item(el, { label, sel: on, check: on, onClick: run(() => { if (!m.setScope(it, id)) toast('Uploaded pictures stay on one chart. Use an image link to share a picture.', 4000); }) });
  }
  sep(el);
  sec(el, 'Folder');
  const field = document.createElement('div');
  field.className = 'dl-save';
  field.innerHTML = `<input type="text" maxlength="40" list="draw-folders" value="${escapeHTML(it.folder || '')}" placeholder="No folder" aria-label="Folder"><datalist id="draw-folders">${m.folders().map(f => `<option value="${escapeHTML(f)}">`).join('')}</datalist>`;
  const input = field.querySelector('input');
  input.onchange = () => m.setFolder(it, input.value);
  input.onkeydown = e => { if (e.key === 'Enter') input.blur(), close(); };
  el.append(field);
}
