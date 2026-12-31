// "My default" and named templates for indicator settings, kept in this browser apart from the chart layouts.
// Keys are 'ind:<id>' for library indicators and 'study:<id>' for built-in studies (both have a "cvd").
import { store } from '../util.js';

const KEY = 'indicatorPresets';
export const NAME_MAX = 40;
export const cleanName = name => String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX).trim();
const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);

export class IndicatorPresets {
  constructor(storage = store) { this.storage = storage; }
  read() {
    const v = this.storage.get(KEY, null);
    return { v: 1, defaults: isObject(v?.defaults) ? v.defaults : {}, templates: isObject(v?.templates) ? v.templates : {} };
  }
  /** false when the browser refused to store it. */
  write(data) { return this.storage.set(KEY, data) !== false; }

  defaultFor(key) { const d = this.read().defaults; return Object.hasOwn(d, key) && isObject(d[key]) ? d[key] : null; }
  saveDefault(key, snapshot) { const d = this.read(); d.defaults[key] = snapshot; return this.write(d); }
  clearDefault(key) { const d = this.read(); delete d.defaults[key]; return this.write(d); }

  templates(key) {
    const t = this.read().templates;
    return Object.hasOwn(t, key) && Array.isArray(t[key]) ? t[key].filter(x => isObject(x) && typeof x.name === 'string') : [];
  }
  /** Same name, ignoring case, replaces. Returns 'saved', 'replaced', 'unnamed' or 'failed'. */
  saveTemplate(key, name, snapshot) {
    name = cleanName(name);
    if (!name) return 'unnamed';
    const d = this.read(), list = this.templates(key), at = list.findIndex(x => x.name.toLowerCase() === name.toLowerCase());
    if (at >= 0) list[at] = { ...snapshot, name }; else list.push({ ...snapshot, name });
    d.templates[key] = list.sort((a, b) => a.name.localeCompare(b.name));
    return this.write(d) ? (at >= 0 ? 'replaced' : 'saved') : 'failed';
  }
  deleteTemplate(key, name) {
    const d = this.read();
    d.templates[key] = this.templates(key).filter(x => x.name !== name);
    return this.write(d);
  }
}
export const presets = new IndicatorPresets();
