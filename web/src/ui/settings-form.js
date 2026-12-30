// The HTML of the shared settings layout, built from an indicator's input definitions. No DOM access here.
//
// An input lands under Style when it is a colour, a line width, an opacity, a "show ..." switch or in a group
// named Style, Colors, Display or Labels; everything else is under Inputs. `tab: 'inputs' | 'style'` overrides.
// `labels: [...]` names the entries of a `color[]` input one by one. `optionLabels: { value: text }` words the
// options of a select; the stored value stays the option itself.
import { escapeHTML, TFS, tfLabel } from '../util.js';
import { isColorInput, isRole, toHexColor } from '../chart/theme-roles.js';
import { intervalsText, supportsInterval } from '../chart/indicator-visibility.js';

export const TABS = [['inputs', 'Inputs'], ['style', 'Style'], ['visibility', 'Visibility']];
const groupName = g => String(g || '').replace(/^\d+\.\s*/, '');
export function tabOf(i) {
  if (i.tab === 'inputs' || i.tab === 'style') return i.tab;
  if (isColorInput(i) || /^(style|colou?rs?|display|labels)$/i.test(groupName(i.group))) return 'style';
  if (i.type === 'boolean') return /^(show[A-Z_]|smooth$)/.test(i.name) ? 'style' : 'inputs';
  if (i.type === 'select') return /^(style|side)$/.test(i.name) ? 'style' : 'inputs';
  return /width$|opacity$|^fontSize$/i.test(i.name) ? 'style' : 'inputs';
}

const attr = (name, v) => (v == null ? '' : ` ${name}="${escapeHTML(v)}"`);
/** What the swatch says about itself. */
export const colorState = (own, dflt) => (own != null ? 'Custom' : isRole(dflt) ? 'Theme' : 'Default');

function colorField(id, i, k, label, own, dflt) {
  return `<label for="${id}">${escapeHTML(label)}</label>
    <span class="color-field" data-n="${escapeHTML(i.name)}"${k == null ? '' : ` data-k="${k}"`}${attr('data-default', dflt)}${attr('data-own', own)}>
      <input id="${id}" type="color" value="${toHexColor(own ?? dflt)}" aria-describedby="${id}-s">
      <span class="color-state" id="${id}-s">${colorState(own, dflt)}</span>
      <button type="button" class="link-btn" data-color-reset aria-label="Reset ${escapeHTML(label)}"${own == null ? ' hidden' : ''}>Reset</button>
    </span>`;
}
function field(i, inputs, own, defaults, prefix) {
  const id = `${prefix}-${escapeHTML(i.name)}`, label = i.label || i.name, v = inputs[i.name], name = escapeHTML(i.name);
  if (i.type === 'color') return colorField(id, i, null, label, own[i.name], defaults[i.name]);
  if (i.type === 'color[]') {
    const list = inputs[i.name] || [];
    return list.map((_, k) => colorField(`${id}-${k}`, i, k, i.labels?.[k] || (list.length > 1 ? `${label} ${k + 1}` : label), own[i.name]?.[k], defaults[i.name]?.[k] ?? defaults[i.name]?.[0])).join('');
  }
  const lab = `<label for="${id}">${escapeHTML(label)}</label>`;
  if (i.type === 'boolean') return `${lab}<span><input id="${id}" type="checkbox" data-n="${name}"${v ? ' checked' : ''}></span>`;
  if (i.type === 'select' || i.type === 'source') {
    const options = i.options || [], now = options.includes(v) ? v : i.default;
    return `${lab}<select id="${id}" data-n="${name}">${options.map(o => `<option value="${escapeHTML(o)}"${o === now ? ' selected' : ''}>${escapeHTML(i.optionLabels?.[o] ?? o)}</option>`).join('')}</select>`;
  }
  return `${lab}<input id="${id}" type="number" data-n="${name}" data-start="${escapeHTML(v ?? '')}" value="${escapeHTML(v ?? '')}"${attr('min', i.min)}${attr('max', i.max)} step="any">`;
}
export function fieldsHTML(def, tab, { inputs, own, defaults }, prefix) {
  let last = '';
  const rows = (def.inputs || []).filter(i => tabOf(i) === tab).map(i => {
    const g = groupName(i.group), head = g && g !== last ? `<div class="fgroup">${escapeHTML(g)}</div>` : '';
    last = g;
    return head + field(i, inputs, own, defaults, prefix);
  }).join('');
  return rows ? `<div class="form set-form">${rows}</div>` : `<p class="set-empty">This indicator has no ${tab === 'style' ? 'style settings' : 'inputs'}.</p>`;
}

const GROUPS = [['Seconds', t => t < 60], ['Minutes', t => t >= 60 && t < 3600], ['Hours', t => t >= 3600 && t < 86400], ['Days', t => t >= 86400]];
export function visibilityHTML(def, tfs, prefix) {
  const note = intervalsText(def), all = !tfs;
  return `<div class="form set-form"><label for="${prefix}-all">Show on every interval</label><span><input id="${prefix}-all" type="checkbox" data-all-tf${all ? ' checked' : ''}></span></div>
    <div class="set-intervals"${all ? ' hidden' : ''}>${GROUPS.map(([name, has]) => `<fieldset><legend>${name}</legend><div class="tf-grid">${TFS.filter(has).map(tf => {
      const ok = supportsInterval(def, tf);
      return `<label class="tf-chip${ok ? '' : ' unusable'}"><input type="checkbox" data-tf="${tf}"${ok && (all || tfs.includes(tf)) ? ' checked' : ''}${ok ? '' : ' disabled'}><span>${tfLabel(tf)}</span></label>`;
    }).join('')}</div></fieldset>`).join('')}</div>
    <p class="set-error" data-tf-error role="alert" hidden>Choose at least one interval, or show it on every interval.</p>
    ${note ? `<p class="set-note">${escapeHTML(note)}</p>` : ''}`;
}

export function templateOptionsHTML(templates, hasDefault) {
  return `<option value="">Choose…</option>${hasDefault ? '<option value="default">My default</option>' : ''}` +
    templates.map((t, k) => `<option value="t${k}">${escapeHTML(t.name)}</option>`).join('');
}

/** A typed number: blank or invalid falls back, and limits apply. */
export function readNumber(i, raw, fallback) {
  const v = String(raw).trim() === '' ? NaN : Number(raw);
  if (!Number.isFinite(v)) return fallback;
  return Math.min(i.max ?? Infinity, Math.max(i.min ?? -Infinity, v));
}
