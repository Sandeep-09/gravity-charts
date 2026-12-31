// Persistence helpers for drawings: normalisation (including the six legacy tools), templates and
// per-tool default styles. All functions are pure apart from the storage adapter in util.js.
import { store } from '../../util.js';
import { STYLE_DEFAULT, normalizeLevels } from './levels.js';
import { toolDef } from './types.js';
import { newId } from './id.js';
export { newId } from './id.js';

export const MAX_IMAGE_BYTES = 1024 * 1024;
const LEGACY_TWO_POINT = new Set(['trend', 'ray', 'rect', 'measure']);
const STYLE_KEYS = ['color', 'width', 'style', 'fill', 'fillAlpha', 'text', 'textSize', 'textColor', 'font', 'align', 'qty', 'bands', 'size', 'extendLeft', 'extendRight'];

export function normalizePoint(p, index) {
  if (Array.isArray(p)) return { t: +p[0] || 0, p: +(p[1] ?? 0) };
  if (p && typeof p === 'object') {
    const t = p.t ?? p.time ?? p.ts ?? p.x;
    const price = p.p ?? p.price ?? p.y;
    return { t: +t || 0, p: +price || 0 };
  }
  return { t: 0, p: 0 };
}

// Convert anything saved by the current or an older Gravity build into the v2 item shape.
export function normalizeItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const type = raw.type || raw.kind || (Array.isArray(raw.points) || Array.isArray(raw.pts) ? 'trend' : null);
  if (!type) return null;
  const def = toolDef(type) || toolDef(raw.baseId);
  const rawPts = raw.pts || raw.points || [];
  const pts = Array.isArray(rawPts) ? rawPts.map(normalizePoint) : [];
  const item = {
    id: Number(raw.id) || newId(),
    type,
    ...(raw.baseId || def?.baseId ? { baseId: raw.baseId || def.baseId } : {}),
    pts: pts.length ? pts : [{ t: Date.now(), p: 0 }],
    color: raw.color ?? def?.color ?? null,
    width: Number(raw.width) || def?.width || STYLE_DEFAULT.width,
    style: raw.style || def?.style || STYLE_DEFAULT.style,
    fill: raw.fill ?? def?.fill ?? null,
    fillAlpha: raw.fillAlpha ?? def?.fillAlpha ?? STYLE_DEFAULT.fillAlpha,
    text: raw.text != null ? String(raw.text) : (def?.text || ''),
    textSize: Number(raw.textSize) || def?.textSize || STYLE_DEFAULT.textSize,
    textColor: raw.textColor || null,
    align: raw.align || 'left',
    locked: !!raw.locked,
    hidden: !!raw.hidden,
    name: raw.name || def?.name || type,
    tfs: normalizeTfs(raw.tfs ?? raw.visibleTfs),
    levels: raw.levels ? normalizeLevels(raw.levels, type) : (def?.levels ? normalizeLevels(null, type) : undefined),
    qty: raw.qty ?? def?.qty,
    bands: raw.bands,
    src: raw.src || raw.image || '',
    icon: raw.icon || '',
    note: raw.note || '',
    extendLeft: raw.extendLeft === true,
    extendRight: raw.extendRight === true,
    ...(Array.isArray(raw.pattern) ? { pattern: raw.pattern.slice(0, 500).filter(b => b && ['o', 'h', 'l', 'c'].every(k => Number.isFinite(b[k]))).map(({ o, h, l, c }) => ({ o, h, l, c })) } : {}),
    // optional fields: written only when used, so older drawings save exactly as before
    ...(raw.scope === 'layout' || raw.scope === 'all' ? { scope: raw.scope } : {}),
    ...(typeof raw.folder === 'string' && raw.folder.trim() ? { folder: raw.folder.trim().slice(0, 40) } : {}),
    ...(raw.stats === true ? { stats: true } : {}),
  };
  if (!def) { item.readonly = true; item.name = raw.name || type; }
  // a legacy two-point tool that only saved one point falls back to a horizontal line
  if (LEGACY_TWO_POINT.has(type) && pts.length < 2 && type !== 'measure') { item.type = 'hline'; item.name = raw.name || 'Horizontal Line'; }
  return item;
}

export function normalizeTfs(tfs) {
  if (tfs == null || tfs === 'all') return null;
  const list = Array.isArray(tfs) ? tfs.map(Number).filter(n => Number.isFinite(n) && n > 0) : [];
  return list.length ? [...new Set(list)].sort((a, b) => a - b) : null;
}

export function normalizeList(list) {
  if (!Array.isArray(list)) return [];
  return list.map(normalizeItem).filter(Boolean);
}

export function visibleOnTf(item, tf) {
  if (item.hidden) return false;
  if (!item.tfs || !item.tfs.length) return true;
  return item.tfs.includes(+tf);
}

// legacy per-symbol key written by Gravity before drawings moved into chart settings
export function readLegacy(root) {
  const v = store.get('drawings.' + root, null);
  return normalizeList(v);
}

export function styleOf(item) {
  const out = {};
  for (const k of STYLE_KEYS) if (item[k] !== undefined) out[k] = structuredClone(item[k]);
  if (item.levels) out.levels = structuredClone(item.levels);
  return out;
}

export function applyStyle(item, style) {
  for (const k of STYLE_KEYS) if (style[k] !== undefined) item[k] = structuredClone(style[k]);
  if (style.levels && item.levels) item.levels = structuredClone(style.levels);
  return item;
}

export function cloneItem(item, offset = 0) {
  const copy = structuredClone(item);
  copy.id = newId();
  copy.name = (item.name || item.type) + ' copy';
  copy.locked = false;
  if (offset && copy.pts) copy.pts = copy.pts.map(p => ({ t: p.t, p: p.p }));
  return copy;
}

// ------------------------------------------------------------------ templates (browser-local)
const TPL_KEY = 'drawTemplates';
const DEF_KEY = 'drawDefaults';

export function loadTemplates() {
  const v = store.get(TPL_KEY, []);
  return Array.isArray(v) ? v.filter(t => t && t.name && t.style) : [];
}
export function saveTemplate(template) {
  const list = loadTemplates();
  const row = { id: newId(), name: String(template.name || 'Template').slice(0, 40), type: template.type || '', style: template.style || {} };
  const i = list.findIndex(t => t.name === row.name && t.type === row.type);
  if (i >= 0) list[i] = { ...list[i], ...row, id: list[i].id }; else list.push(row);
  store.set(TPL_KEY, list);
  return list;
}
export function deleteTemplate(id) {
  const list = loadTemplates().filter(t => t.id !== +id);
  store.set(TPL_KEY, list);
  return list;
}
export function loadDefaults() {
  const v = store.get(DEF_KEY, {});
  return v && typeof v === 'object' ? v : {};
}
export function setToolDefault(toolId, item) {
  const d = loadDefaults();
  d[toolId] = styleOf(item);
  store.set(DEF_KEY, d);
  return d;
}
export function clearToolDefault(toolId) {
  const d = loadDefaults();
  delete d[toolId];
  store.set(DEF_KEY, d);
  return d;
}
// the style a new drawing starts with: the tool default, else the tool's own defaults
export function initialStyle(toolId) {
  return loadDefaults()[toolId] || null;
}

// image uploads are capped so a drawing set stays inside the localStorage budget
export function validImageSource(src) {
  if (typeof src !== 'string' || !src) return { ok: false, reason: 'No image source' };
  if (/^https?:\/\//i.test(src)) return { ok: true, src };
  if (!/^data:image\//i.test(src)) return { ok: false, reason: 'Use an image URL or upload a PNG, JPEG, GIF or WebP file' };
  const bytes = Math.floor((src.length - src.indexOf(',') - 1) * 0.75);
  if (bytes > MAX_IMAGE_BYTES) return { ok: false, reason: `The image must be ${Math.round(MAX_IMAGE_BYTES / 1024)} KB or smaller` };
  return { ok: true, src };
}

export function serialize(items) {
  return JSON.stringify((items || []).map(i => ({ ...i })));
}
export function deserialize(json) {
  try { return normalizeList(JSON.parse(json || '[]')); } catch { return []; }
}
