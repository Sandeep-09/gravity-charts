// Moving drawings between charts, their order in the list, folders and named sets.
import { store } from '../../util.js';
import { normalizeList, newId } from './store.js';

// ------------------------------------------------------------------ copies that can change symbol
// `ref` is the last price of the chart the drawings came from.
export function packItems(items, { symbol, ref } = {}) {
  return {
    symbol: symbol || '', ref: Number.isFinite(ref) && ref > 0 ? ref : null,
    items: items.map(d => { const copy = structuredClone(d); delete copy.scope; return copy; }),
  };
}
// The same symbol keeps every price. Another symbol keeps each point's percentage distance from the
// last price, rounded to the new tick. Times never change.
export function unpackItems(pack, { symbol, ref, tick } = {}) {
  const move = pack?.symbol !== symbol && pack?.ref > 0 && ref > 0 ? ref / pack.ref : 1;
  return normalizeList(pack?.items).map(d => {
    d.id = newId();
    delete d.scope;
    if (move !== 1) d.pts = d.pts.map(p => ({ t: p.t, p: roundTo(p.p * move, tick) }));
    return d;
  });
}
export function roundTo(v, tick) { return +(tick > 0 ? Math.round(v / tick) * tick : v).toFixed(8); }

// ------------------------------------------------------------------ order: the last item is on top
export function reorder(items, item, where) {
  const i = items.indexOf(item);
  if (i < 0) return items;
  const rest = items.filter(d => d !== item);
  const at = { front: rest.length, back: 0, forward: Math.min(rest.length, i + 1), backward: Math.max(0, i - 1) }[where];
  if (at == null || at === i) return items;
  rest.splice(at, 0, item);
  return rest;
}

// ------------------------------------------------------------------ position tools
const REVERSED = { longPosition: ['shortPosition', 'Long Position', 'Short Position'], shortPosition: ['longPosition', 'Short Position', 'Long Position'] };
export const canReverse = item => !!REVERSED[item?.type];
// Swap long and short: the entry stays, target and stop move to the other side at the same distance.
export function reversePosition(item, tick) {
  const r = REVERSED[item?.type];
  if (!r) return false;
  item.type = r[0];
  if (item.name === r[1]) item.name = r[2];
  const entry = item.pts[0].p;
  item.pts = item.pts.map((p, i) => i ? { t: p.t, p: roundTo(2 * entry - p.p, tick) } : { ...p });
  return true;
}

// ------------------------------------------------------------------ folders
export const cleanFolder = name => String(name ?? '').trim().slice(0, 40);
// [{ name, items }] with folders in name order and loose drawings last under name ''
export function groupByFolder(items) {
  const map = new Map();
  for (const d of items) { const k = d.folder || ''; if (!map.has(k)) map.set(k, []); map.get(k).push(d); }
  return [...map].map(([name, list]) => ({ name, items: list }))
    .sort((a, b) => !a.name - !b.name || a.name.localeCompare(b.name));
}

// ------------------------------------------------------------------ named sets (browser-local)
const SET_KEY = 'drawSets';
export function loadSets() {
  const v = store.get(SET_KEY, []);
  return Array.isArray(v) ? v.filter(s => s && s.name && Array.isArray(s.items)) : [];
}
// Saving under a name that exists for the same symbol replaces it. false means the browser is full.
export function saveSet(name, pack) {
  const label = String(name || '').trim().slice(0, 40);
  if (!label) return false;
  const list = loadSets(), i = list.findIndex(s => s.name === label && s.symbol === pack.symbol);
  const row = { id: i >= 0 ? list[i].id : newId(), name: label, savedAt: Date.now(), ...pack };
  if (i >= 0) list[i] = row; else list.push(row);
  return store.set(SET_KEY, list);
}
export function deleteSet(id) { return store.set(SET_KEY, loadSets().filter(s => s.id !== +id)); }

// ------------------------------------------------------------------ clipboard, shared by all tabs
const CLIP_KEY = 'drawClipboard';
let clip = null;
export function setClipboard(pack) { clip = pack; store.set(CLIP_KEY, pack); }
export function getClipboard() {
  const v = store.get(CLIP_KEY, null) || clip;
  return v && Array.isArray(v.items) && v.items.length ? v : null;
}
