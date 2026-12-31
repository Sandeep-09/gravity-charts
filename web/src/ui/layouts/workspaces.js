// Saved layouts (state.workspaces): open tabs, copies, files, and chart templates. No DOM in here.
import { isInterval } from '../../data/intervals/parse.js';
import { formulaRoot } from '../../data/intervals/formula.js';
import { EXTRA_TYPES } from '../../chart/types/index.js';
function validRoot(root) {
  if (/^[A-Z0-9_&:.\-]{1,32}$/i.test(root)) return true;
  if (!/^=[a-z0-9_&:.+*/()'" -]+$/i.test(root)) return false;
  try { return formulaRoot(root) === root; } catch { return false; }
}
import { parseLayout, layoutId } from './grid.js';

export const MAX_CHARTS = 16;
export const MAX_TEMPLATES = 50;
const TYPES = ['candles', 'hollow', 'ha', 'bars', 'line', 'area', 'footprint', 'heatmap', ...EXTRA_TYPES.map(t => t.id).filter(Boolean)];
const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
const nextId = list => Math.max(0, ...list.map(x => Number(x.id) || 0)) + 1;
const cleanName = (name, fallback) => String(name ?? '').trim().slice(0, 40) || fallback;

// Repair only what would stop the app: anything else in a saved state is kept, even when this build does not know it.
export function repairState(state) {
  state.panels = Array.isArray(state.panels) ? [...new Set(state.panels.filter(id => typeof id === 'string'))] : [];
  state.workspaces = state.workspaces.filter(isObject);
  const used = new Set();
  for (const w of state.workspaces) {
    if (!Number.isFinite(w.id) || used.has(w.id)) w.id = nextId([...state.workspaces.filter(x => Number.isFinite(x.id)), ...[...used].map(id => ({ id }))]);
    used.add(w.id);
    w.charts = Array.isArray(w.charts) ? w.charts.filter(isObject) : [];
    if (typeof w.name !== 'string') w.name = 'Workspace ' + w.id;
    if (!(w.active >= 0)) w.active = 0;
  }
  if (!(Number.isInteger(state.ws) && state.workspaces[state.ws])) state.ws = 0;
  return state;
}

// Tabs in the top bar: pinned first, closed ones left out. The layout on screen always has a tab.
export function openTabs(state) {
  const rows = state.workspaces.map((w, i) => ({ w, i })).filter(({ w, i }) => !w.closed || i === state.ws);
  return [...rows.filter(r => r.w.pinned), ...rows.filter(r => !r.w.pinned)];
}
// Closing a tab keeps the layout; the manager opens it again.
export function closeTab(state, i) {
  const tabs = openTabs(state), at = tabs.findIndex(t => t.i === i);
  if (at < 0 || tabs.length < 2 || state.workspaces[i].pinned) return false;
  state.workspaces[i].closed = true;
  if (i === state.ws) state.ws = (tabs[at + 1] || tabs[at - 1]).i;
  return true;
}
export function openLayout(state, i) {
  if (!state.workspaces[i]) return false;
  delete state.workspaces[i].closed; state.ws = i;
  return true;
}
export function deleteLayout(state, i) {
  if (!state.workspaces[i] || state.workspaces.length < 2) return false;
  const shown = i === state.ws;
  let next = state.ws;
  if (shown) { const others = openTabs(state).filter(t => t.i !== i); next = others.length ? others[0].i : i ? 0 : 1; }
  state.workspaces.splice(i, 1);
  state.ws = next > i ? next - 1 : next;
  delete state.workspaces[state.ws].closed;
  return true;
}
export function duplicateLayout(state, i) {
  const from = state.workspaces[i]; if (!from) return -1;
  const copy = structuredClone(from);
  copy.id = nextId(state.workspaces); copy.name = cleanName(from.name.slice(0, 35) + ' copy', 'Copy');
  delete copy.closed; delete copy.pinned; delete copy.favourite;
  state.workspaces.splice(i + 1, 0, copy);
  if (state.ws > i) state.ws++;
  return i + 1;
}
// Favourites first, then pinned, then the saved order.
export function findLayouts(state, query = '') {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const text = w => [w.name, ...w.charts.map(c => c.root)].join(' ').toLowerCase();
  const rank = w => (w.favourite ? 0 : 2) + (w.pinned ? 0 : 1);
  return state.workspaces.map((w, i) => ({ w, i })).filter(({ w }) => words.every(q => text(w).includes(q)))
    .sort((a, b) => rank(a.w) - rank(b.w) || a.i - b.i);
}

// ---------------------------------------------------------------- files
export function exportLayout(workspace, now = Date.now()) {
  const layout = structuredClone(workspace);
  for (const k of ['id', 'closed', 'pinned', 'favourite']) delete layout[k];
  return { app: 'gravity', kind: 'layout', version: 1, exportedAt: new Date(now).toISOString(), layout };
}
const refuse = message => { throw new Error(message); };
const finiteIn = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi;
// Pictures come only from the file itself: a web address in a shared file would report who opened it.
const localPictures = list => Array.isArray(list) ? list.filter(isObject).map(d => { const copy = { ...d }; for (const k of ['src', 'image']) if (copy[k] && !/^data:image\//i.test(copy[k])) delete copy[k]; return copy; }) : [];

function importChart(raw) {
  if (!isObject(raw) || typeof raw.root !== 'string' || !validRoot(raw.root)) refuse('A chart in this file has no valid symbol.');
  const c = structuredClone(raw);
  if (!isInterval(c.tf)) c.tf = 300;
  if (!TYPES.includes(c.type)) c.type = 'candles';
  if (!finiteIn(c.spacing, 1, 420)) delete c.spacing;
  c.indicators = Array.isArray(c.indicators) ? c.indicators.filter(x => isObject(x) && typeof x.id === 'string').slice(0, 40) : [];
  for (const k of ['studyInputs', 'studyHidden', 'studyTfs']) if (k in c && !isObject(c[k])) delete c[k];
  if ('drawings' in c) c.drawings = localPictures(c.drawings);
  if ('drawingsBySymbol' in c) c.drawingsBySymbol = isObject(c.drawingsBySymbol) ? Object.fromEntries(Object.entries(c.drawingsBySymbol).map(([k, v]) => [k, localPictures(v)])) : {};
  return c;
}
// Returns a workspace without an id, or throws a message for the user. supports(root): does this site serve the symbol?
export function parseLayoutFile(text, supports = () => true) {
  let data; try { data = JSON.parse(text); } catch { refuse('This is not a layout file.'); }
  if (data?.app !== 'gravity' || data.kind !== 'layout' || !isObject(data.layout)) refuse('This is not a Gravity layout file.');
  if (data.version !== 1) refuse('This layout was saved by a newer version of Gravity.');
  const raw = data.layout;
  if (!Array.isArray(raw.charts) || !raw.charts.length) refuse('This layout has no charts.');
  if (raw.charts.length > MAX_CHARTS) refuse(`A layout can hold up to ${MAX_CHARTS} charts.`);
  const charts = raw.charts.map(importChart), missing = charts.find(c => !supports(c.root));
  if (missing) refuse(`This site does not serve ${missing.root}.`);
  const { rows, cols, n } = parseLayout(raw.layout);
  const out = { name: cleanName(raw.name, 'Imported layout'), layout: layoutId(rows, cols), active: Number.isInteger(raw.active) && raw.active >= 0 && raw.active < n ? raw.active : 0, charts };
  if (isObject(raw.sync)) out.sync = { symbol: raw.sync.symbol === true, interval: raw.sync.interval === true, time: raw.sync.time === true };
  return out;
}
export function addLayout(state, workspace) {
  state.workspaces.push({ id: nextId(state.workspaces), ...workspace });
  state.ws = state.workspaces.length - 1;
  return state.ws;
}

// ---------------------------------------------------------------- chart templates: the look of a chart, not what it shows
const NOT_IN_TEMPLATE = ['root', 'tf', 'drawings', 'drawingsBySymbol', 'symbolPresets', 'stockDefaultsApplied', 'stockAutoRowPending', 'prevType', 'prevSpacing'];
export const templates = state => Array.isArray(state.chartTemplates) ? state.chartTemplates.filter(t => isObject(t) && isObject(t.chart)) : [];
export function saveTemplate(state, name, chart) {
  const list = templates(state), row = { id: nextId(list), name: cleanName(name, 'Template'), chart: structuredClone(chart) };
  for (const k of NOT_IN_TEMPLATE) delete row.chart[k];
  state.chartTemplates = [row, ...list.filter(t => t.name !== row.name)].slice(0, MAX_TEMPLATES);
  return row;
}
export function deleteTemplate(state, id) { state.chartTemplates = templates(state).filter(t => t.id !== id); }
// Changed in place: the drawing history and the open chart both point at this object.
export function applyTemplate(chart, template) {
  const keep = Object.fromEntries(NOT_IN_TEMPLATE.filter(k => k in chart).map(k => [k, chart[k]]));
  for (const k of Object.keys(chart)) delete chart[k];
  return Object.assign(chart, structuredClone(template.chart), keep);
}

// ---------------------------------------------------------------- read-only view of one layout (?view=<id>)
export function viewState(state, id) {
  const w = state.workspaces.find(x => x.id === id); if (!w) return null;
  return { ...structuredClone({ ...state, workspaces: [w] }), ws: 0, panels: [], lockDrawings: true };
}
