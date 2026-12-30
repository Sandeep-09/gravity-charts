// The "more" menu of one indicator, and copying indicators between the charts of a layout.
import { icon } from '../../icons.js';
import { openPopover, sep, item, toggleItem, toast } from '../popover.js';
import { packInputs } from '../../chart/indicator-inputs.js';
import { escapeHTML } from '../../util.js';

const setup = x => ({ inputs: packInputs(x.def, x.inputs, x.own), tfs: x.tfs || null, behind: !!x.behind });
const signature = x => JSON.stringify([x.id, setup(x)]);
/** Adds the given indicators to every other chart. A chart that already has the same one, set the same way, keeps it. */
export function copyIndicators(charts, from, list) {
  const out = { copied: 0, same: 0, full: 0 };
  for (const ch of charts) {
    if (ch === from) continue;
    const have = new Set(ch.inds.list.map(signature));
    for (const x of list) {
      if (have.has(signature(x))) { out.same++; continue; }
      const { inputs, tfs, behind } = structuredClone(setup(x));
      if (ch.inds.add(x.id, inputs, x.visible, false, { tfs, behind })) out.copied++; else out.full++;
    }
  }
  return out;
}
export function copyMessage({ copied, same, full }) {
  const parts = [copied ? `Copied ${copied} ${copied === 1 ? 'indicator' : 'indicators'}.` : 'Nothing was copied.'];
  if (same) parts.push(`${same} already there.`);
  if (full) parts.push(`${full} did not fit: a chart holds a limited number.`);
  return parts.join(' ');
}
export function copyToOtherCharts(app, ch, list) {
  toast(escapeHTML(copyMessage(copyIndicators(app.charts, ch, list))), 3500);
  app.save(); app.renderTicker();
}

export function openIndicatorMenu(app, ch, ind, anchor) {
  if (!ind || app.readOnly) return;
  const g = n => `<span class="mi-glyph">${icon(n, 15, 1.6)}</span>`, others = app.charts.length - 1, alone = !!ind.solo;
  const el = openPopover(anchor, (menu, close) => {
    menu.style.width = '248px';
    item(menu, { label: alone ? 'Show the whole chart' : 'Show only this', ic: g(alone ? 'minimize-2' : 'maximize-2'), onClick: () => { close(); ch.inds.setSolo(alone ? null : ind.uid); } });
    if (ind.def.position !== 'pane') toggleItem(menu, { label: 'Draw behind the candles', ic: g('layers'), on: !!ind.behind, onChange: on => ch.inds.setBehind(ind.uid, on) });
    sep(menu);
    item(menu, { label: 'Copy to the other charts', ic: g('list-plus'), disabled: others < 1, onClick: () => { close(); copyToOtherCharts(app, ch, [ind]); } });
  });
  el?.querySelector('.mi')?.focus({ preventScroll: true });
}
