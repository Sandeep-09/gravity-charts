// The list of side panels and the Panels menu. To add a panel, call registerPanel once at startup, before app.start():
//   registerPanel({ id: 'flow', title: 'Flow', icon: 'waves', group: 'Order flow', create: dock => new FlowPanel(dock) });
// To load the code only when the panel is opened:
//   create: dock => import('./ui/flow/panel.js').then(m => new m.FlowPanel(dock))
// The panel object needs `el`, setRoot(root) and destroy(). render() and schedule() are optional.
// Optional fields: kbd (['⌥', 'A']), keywords, blocked(app) → a reason that disables the item.
// A menu item that is not a panel gives run(app) and on(app) in place of create.
export const GROUPS = ['Order flow', 'Market', 'Tools', 'Yours', 'More'];
const entries = new Map();

export function registerPanel(def) {
  if (!def || typeof def.id !== 'string' || !def.id || typeof def.title !== 'string') throw new TypeError('A panel needs an id and a title');
  if (typeof def.create !== 'function' && typeof def.run !== 'function' && !def.builtin) throw new TypeError(`Panel ${def.id} needs create(dock) or run(app)`);
  entries.set(def.id, { group: 'More', icon: 'panels-top-left', ...def });
  return () => entries.delete(def.id);
}
export const panelEntry = id => entries.get(id) || null;
export const panelEntries = () => [...entries.values()];
export const isPanel = id => { const e = entries.get(id); return !!e && !e.run; };

export function groupedEntries(query = '') {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const list = panelEntries().filter(e => { const text = [e.title, e.group, e.keywords || ''].join(' ').toLowerCase(); return words.every(w => text.includes(w)); });
  const names = [...GROUPS, ...new Set(list.map(e => e.group).filter(g => !GROUPS.includes(g)))];
  return names.map(name => ({ name, items: list.filter(e => e.group === name) })).filter(g => g.items.length);
}

// ---------------------------------------------------------------- where each panel sits
// saved: { cols: [['book','tape'],['alerts']], heights: { book: 1.5 }, widths: [1, 1] }. A state without it (every
// layout from before) is one column in the saved order.
export function arrange(ids, saved) {
  const cols = [], placed = new Set();
  const old = Array.isArray(saved?.cols) ? saved.cols : [], widths = [];
  old.forEach((col, i) => {
    const kept = (Array.isArray(col) ? col : []).filter(id => ids.includes(id) && !placed.has(id) && placed.add(id));
    if (kept.length) { cols.push(kept); widths.push(share(saved.widths?.[i])); }
  });
  const fresh = ids.filter(id => !placed.has(id));
  if (fresh.length) { if (cols.length) cols.at(-1).push(...fresh); else { cols.push(fresh); widths.push(1); } }
  const heights = {}; for (const id of ids) heights[id] = share(saved?.heights?.[id]);
  return { cols, widths, heights };
}
const share = v => Number.isFinite(v) && v >= 0.05 && v <= 20 ? v : 1;

// dir: 'left' | 'right' (a column of its own past the next one, or into the next one) | 'up' | 'down'
export function movePanel(place, id, dir) {
  const cols = place.cols.map(c => [...c]), widths = [...place.widths], c = cols.findIndex(col => col.includes(id));
  if (c < 0) return place;
  const r = cols[c].indexOf(id);
  if (dir === 'up' || dir === 'down') {
    const to = r + (dir === 'up' ? -1 : 1); if (to < 0 || to >= cols[c].length) return place;
    [cols[c][r], cols[c][to]] = [cols[c][to], cols[c][r]];
  } else {
    const to = c + (dir === 'left' ? -1 : 1), outside = to < 0 || to >= cols.length;
    if (outside && cols[c].length === 1) return place;
    cols[c].splice(r, 1);
    if (!outside) cols[to].push(id); else if (to < 0) { cols.unshift([id]); widths.unshift(1); } else { cols.push([id]); widths.push(1); }
  }
  const keep = cols.map((col, i) => col.length ? i : -1).filter(i => i >= 0);
  return { cols: keep.map(i => cols[i]), widths: keep.map(i => widths[i]), heights: place.heights };
}
export const canMove = (place, id, dir) => movePanel(place, id, dir) !== place;

// Drag the line between two neighbours: sizes in px, in the same proportion as the shares they stand for.
export function resizePair(sizeA, sizeB, shareA, shareB, delta, min) {
  const total = sizeA + sizeB, floor = Math.min(min, total / 2), a = Math.max(floor, Math.min(total - floor, sizeA + delta));
  const sum = shareA + shareB;
  return [sum * a / total, sum * (total - a) / total];
}
