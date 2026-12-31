// Shared drawings. A drawing with scope 'layout' or 'all' is kept as an ordinary copy (same id) in
// the saved list of every chart it reaches, so an older build still reads and draws it. No scope
// field means the drawing belongs to one chart, which is how every older drawing is saved.
import { normalizeList, readLegacy } from './store.js';

export const SCOPES = [['chart', 'This chart'], ['layout', 'This layout'], ['all', 'All layouts']];
export const scopeOf = item => item?.scope === 'layout' || item?.scope === 'all' ? item.scope : 'chart';

const workspacesOf = state => Array.isArray(state?.workspaces) ? state.workspaces : [];
const reaches = (item, sameLayout) => { const s = scopeOf(item); return s === 'all' || (s === 'layout' && sameLayout); };

// every other saved chart, and whether it sits in the same layout as `settings`
export function siblingSlots(state, settings) {
  const home = workspacesOf(state).find(w => (w?.charts || []).includes(settings));
  if (!home) return [];
  return workspacesOf(state).flatMap(w => (w?.charts || [])
    .filter(c => c && c !== settings).map(c => ({ settings: c, sameLayout: w === home })));
}

// The list a chart would load for a symbol. null when it has none yet: it picks shared drawings up
// itself when it first opens that symbol.
function slotList(c, root) {
  const saved = c.drawingsBySymbol?.[root];
  if (Array.isArray(saved)) return saved;
  if (c.root !== root) return null;
  return normalizeList(Array.isArray(c.drawings) ? c.drawings : readLegacy(root));
}

// shared drawings on other charts that `list` does not hold yet
export function missingShared(state, settings, root, list) {
  const have = new Set(list.map(d => d.id)), out = [];
  for (const slot of siblingSlots(state, settings)) {
    for (const raw of slot.settings.drawingsBySymbol?.[root] || []) {
      if (!reaches(raw, slot.sameLayout) || have.has(Number(raw.id))) continue;
      const [item] = normalizeList([structuredClone(raw)]);
      if (!item) continue;
      have.add(item.id); out.push(item);
    }
  }
  return out;
}

// Copy what changed between two versions of one chart's list to the charts it is shared with.
// A same-id drawing that is not itself shared is left alone: it is that chart's own drawing.
// Returns [{ settings, list }] for the charts that changed.
export function syncShared(state, settings, root, before, after) {
  const was = new Map(before.map(d => [d.id, d])), now = new Map(after.map(d => [d.id, d]));
  const changed = after.filter(d => scopeOf(d) !== 'chart' && JSON.stringify(d) !== JSON.stringify(was.get(d.id)));
  const lapsed = before.filter(d => scopeOf(d) !== 'chart' && scopeOf(now.get(d.id)) !== scopeOf(d));
  if (!changed.length && !lapsed.length) return [];
  const touched = [];
  for (const slot of siblingSlots(state, settings)) {
    const old = slotList(slot.settings, root);
    if (!old) continue;
    let list = old.slice(), dirty = false;
    for (const item of lapsed) {
      if (!reaches(item, slot.sameLayout) || reaches(now.get(item.id), slot.sameLayout)) continue;
      const kept = list.filter(d => d.id !== item.id || scopeOf(d) === 'chart');
      if (kept.length !== list.length) { list = kept; dirty = true; }
    }
    for (const item of changed) {
      if (!reaches(item, slot.sameLayout)) continue;
      const i = list.findIndex(d => d.id === item.id);
      if (i >= 0 && scopeOf(list[i]) === 'chart') continue;
      if (i >= 0) list[i] = structuredClone(item); else list.push(structuredClone(item));
      dirty = true;
    }
    if (!dirty) continue;
    const c = slot.settings;
    c.drawingsBySymbol = c.drawingsBySymbol || {};
    c.drawingsBySymbol[root] = list;
    if (c.root === root) c.drawings = list;
    touched.push({ settings: c, list });
  }
  return touched;
}
