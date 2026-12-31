// Order and merging of the panes under the price, and dragging them by their legend row.
// s.paneLayout is a list of panes from top to bottom, each a list of keys drawn on one scale. Without it every
// study has its own pane in the order it was added.

/** Stable keys for indicators, whose uid changes on every load: definition id plus its place among equals. */
export function paneKeys(inds) {
  const seen = new Map();
  return inds.map(x => { const n = seen.get(x.id) || 0; seen.set(x.id, n + 1); return `${x.id}#${n}`; });
}

export function arrangePanes(keys, saved) {
  const left = new Set(keys), out = [];
  for (const group of Array.isArray(saved) ? saved : []) {
    const g = (Array.isArray(group) ? group : []).filter(k => left.delete(k));
    if (g.length) out.push(g);
  }
  for (const k of keys) if (left.has(k)) out.push([k]);
  return out;
}

/** Move `key` before or after the pane holding `target`, or into it. `target` null means under the price. */
export function movePane(groups, key, target, where) {
  if (key === target) return groups;
  const inTarget = groups.find(g => g.includes(target));
  if (where === 'merge' && inTarget?.includes(key)) return groups;
  const out = groups.map(g => g.filter(k => k !== key)).filter(g => g.length);
  const at = out.findIndex(g => inTarget && g.some(k => inTarget.includes(k)));
  if (target == null) return [[key], ...out];
  if (at < 0) return groups;
  if (where === 'merge') out[at] = [...out[at], key];
  else out.splice(where === 'before' ? at : at + 1, 0, [key]);
  return out;
}

/** Where a drop at height y goes: the middle half of a pane merges, its edges place before or after. */
export function dropSpot(panes, y) {
  const p = panes.find(q => y >= q.top && y < q.top + q.h);
  if (!p) return null;
  if (p.kind === 'main') return { pane: p, where: 'after' };
  const f = (y - p.top) / p.h;
  return { pane: p, where: f < 0.25 ? 'before' : f > 0.75 ? 'after' : 'merge' };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Dragging a pane legend row moves its study; Alt+Up and Alt+Down do the same from the keyboard. */
export function bindPaneDrag(ch, el) {
  let drag = null, moved = false;
  const keyOf = row => row.dataset.sid || ch.paneKeyOf(+row.dataset.uid);
  const y = e => e.clientY - ch.el.getBoundingClientRect().top;
  const resolve = at => {
    const spot = dropSpot(ch.panes, at); if (!spot) return null;
    if (spot.pane.kind === 'main') return { ...spot, target: null };
    if (spot.where === 'merge' && !(ch.canMerge(drag.key) && spot.pane.keys.every(k => ch.canMerge(k)))) spot.where = at < spot.pane.top + spot.pane.h / 2 ? 'before' : 'after';
    return { ...spot, target: spot.pane.keys.find(k => k !== drag.key) ?? drag.key };
  };
  el.addEventListener('pointerdown', e => {
    const row = e.target.closest('.lg-ind');
    if (e.button !== 0 || !row || e.target.closest('.lg-ind-btns')) return;
    moved = false;
    drag = { key: keyOf(row), y: e.clientY, id: e.pointerId };
  });
  el.addEventListener('pointermove', e => {
    if (!drag) return;
    if (!moved && Math.abs(e.clientY - drag.y) < 6) return;
    if (!moved) { moved = true; el.setPointerCapture(drag.id); document.body.style.cursor = 'grabbing'; }
    ch.paneDrop = resolve(y(e)); ch.invalidateOverlay();
  });
  const end = e => {
    if (!drag) return;
    const spot = moved && e.type === 'pointerup' ? resolve(y(e)) : null, { key } = drag;
    setTimeout(() => { moved = false; }); // after the click that ends a drag
    drag = null; ch.paneDrop = null; document.body.style.cursor = ''; ch.invalidateOverlay();
    if (spot && spot.target !== key) ch.setPaneLayout(movePane(ch.paneGroups(), key, spot.target, spot.where));
  };
  el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  el.addEventListener('click', e => { if (moved) { moved = false; e.stopImmediatePropagation(); e.preventDefault(); } }, true);
  el.addEventListener('keydown', e => {
    const row = e.target.closest?.('.lg-ind');
    if (!row || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault(); e.stopPropagation();
    const key = keyOf(row), groups = ch.paneGroups(), i = groups.findIndex(g => g.includes(key)), up = e.key === 'ArrowUp';
    // a merged study first leaves its pane, then travels
    const next = groups[i].length > 1 ? movePane(groups, key, groups[i].find(k => k !== key), up ? 'before' : 'after')
      : groups[i + (up ? -1 : 1)] ? movePane(groups, key, groups[i + (up ? -1 : 1)][0], up ? 'before' : 'after') : groups;
    if (same(next, groups)) return;
    ch.setPaneLayout(next);
    const uid = row.dataset.uid;
    el.querySelector(uid ? `[data-uid="${uid}"] .lg-ind-name` : `[data-sid="${row.dataset.sid}"] .lg-ind-name`)?.focus();
  });
}
