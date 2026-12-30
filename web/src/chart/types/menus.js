// Right-click menus of the price axis (scale, labels, compare, type settings) and the time axis (sessions, clock).
import { openPopover, sec, sep, toggleItem, item } from '../../ui/popover.js';
import { icon } from '../../icons.js';
import { escapeHTML } from '../../util.js';
import { SCALE_MODES, scaleMode } from './scale.js';
import { MARKS, MARK_MODES, markMode, setMarkMode } from './axis-marks.js';
import { MAX_COMPARE } from './compare.js';

const FIELD = 'height:26px;padding:0 6px;border-radius:6px;border:1px solid var(--border-3);background:var(--hover);color:var(--text);font:inherit;font-size:12px;';
const ROW = 'display:flex;align-items:center;gap:8px;padding:4px 10px;font-size:12.5px;';
let labels = 0;

function field(el, label, control) {
  const d = document.createElement('div'); d.style.cssText = ROW;
  control.id = 'axis-field-' + ++labels;
  d.innerHTML = `<label for="${control.id}" style="flex:1">${escapeHTML(label)}</label>`;
  control.style.cssText = FIELD + 'width:122px;';
  d.append(control); el.append(d);
  return control;
}
function choice(el, label, options, value, onChange) {
  const s = document.createElement('select');
  s.innerHTML = options.map(([id, text]) => `<option value="${id}">${escapeHTML(text)}</option>`).join('');
  s.value = value; s.onchange = () => onChange(s.value);
  return field(el, label, s);
}
function number(el, label, value, onChange) {
  const i = document.createElement('input');
  i.type = 'number'; i.min = '0'; i.step = 'any'; i.placeholder = 'Auto'; i.value = value ?? '';
  i.onchange = () => onChange(i.value !== '' && +i.value > 0 ? +i.value : null);
  return field(el, label, i);
}

const TYPE_FIELDS = {
  linebreak: [['lines', 'Lines to break', '3']], kagi: [['reversal', 'Reversal (price)']], tpo: [['tpoRow', 'Row size (ticks)']],
  pnf: [['box', 'Box size (price)'], ['boxes', 'Boxes to reverse', '3']], baseline: [['baseline', 'Baseline price', 'Middle']],
};
function typeSettings(el, ch) {
  const fields = TYPE_FIELDS[ch.s.type]; if (!fields) return;
  const set = (k, v) => { const o = { ...ch.s.typeOpts, [k]: v }; if (v == null) delete o[k]; ch.setOpt('typeOpts', o); };
  sec(el, 'Chart type');
  for (const [k, label, auto] of fields) { const i = number(el, label, ch.s.typeOpts?.[k], v => set(k, v)); if (auto) i.placeholder = auto; }
  if (ch.s.type === 'pnf') choice(el, 'Prices used', [['close', 'Close'], ['hl', 'High and low']], ch.s.typeOpts?.pnfMethod || 'close', v => set('pnfMethod', v));
  sep(el);
}

function compareSection(el, ch, symbols, reopen) {
  sec(el, 'Compare');
  const list = ch.s.compare || [];
  for (const c of list) item(el, { html: `Remove ${escapeHTML(c.root)}`, ic: `<span class="mi-glyph">${icon('x', 14, 1.8)}</span>`, onClick: () => { ch.removeCompare(c.root); reopen(); } });
  if (list.length >= MAX_COMPARE) return;
  const d = document.createElement('form'), id = 'axis-compare-' + ++labels;
  d.style.cssText = ROW;
  d.innerHTML = `<input aria-label="Symbol to compare" placeholder="Symbol" list="${id}" autocomplete="off" style="${FIELD}flex:1;min-width:0"><datalist id="${id}">${symbols.filter(m => m.root !== ch.s.root && !list.some(c => c.root === m.root)).map(m => `<option value="${escapeHTML(m.root)}">${escapeHTML(m.name || '')}</option>`).join('')}</datalist><button type="submit" style="${FIELD}cursor:pointer">Add</button>`;
  const input = d.querySelector('input');
  input.oninput = () => input.setCustomValidity('');
  d.onsubmit = e => {
    e.preventDefault();
    const v = input.value.trim().toUpperCase(), m = symbols.find(x => x.root.toUpperCase() === v || x.symbol?.toUpperCase() === v);
    if (m && ch.addCompare(m.root)) return reopen();
    input.setCustomValidity(m ? 'Already on this chart' : 'No such symbol'); input.reportValidity();
  };
  el.append(d);
}

function openAt(e, build) {
  const anchor = document.createElement('span'); anchor.className = 'menu-point';
  anchor.style.left = e.clientX + 'px'; anchor.style.top = e.clientY + 'px';
  document.getElementById('layer').append(anchor);
  return openPopover(anchor, (el, close) => { el.style.width = '290px'; el.style.maxHeight = 'calc(100vh - 16px)'; el.style.overflowY = 'auto'; build(el, close); }, { onClose: () => anchor.remove() });
}

export function openScaleMenu(ch, e, { symbols = [], onAlert } = {}) {
  const at = { clientX: e.clientX, clientY: e.clientY };
  openAt(at, (el, close) => {
    if (onAlert) { item(el, { label: 'Price alert…', ic: `<span class="mi-glyph">${icon('bell', 14, 1.8)}</span>`, onClick: () => { close(); onAlert(at); } }); sep(el); }
    typeSettings(el, ch);
    sec(el, 'Price scale');
    choice(el, 'Show', SCALE_MODES, scaleMode(ch.s), v => ch.setOpt('scaleMode', v));
    choice(el, 'Side', [['right', 'Right'], ['left', 'Left']], ch.s.axisSide || 'right', v => ch.setOpt('axisSide', v));
    toggleItem(el, { label: 'Invert scale', on: !!ch.s.invertScale, onChange: v => ch.setOpt('invertScale', v) });
    toggleItem(el, { label: 'Zoom price with time', on: !!ch.s.lockRatio, onChange: v => ch.setOpt('lockRatio', v) });
    sep(el); sec(el, 'Labels and lines');
    for (const [id, label] of MARKS) choice(el, label, MARK_MODES, markMode(ch.s, id), v => { setMarkMode(ch.s, id, v); ch.setOpt('axisMarks', ch.s.axisMarks); });
    sep(el);
    compareSection(el, ch, symbols, () => { close(); openScaleMenu(ch, at, { symbols, onAlert }); });
  });
}

export function openTimeMenu(ch, e) {
  openAt(e, el => {
    const flag = (label, key, on) => toggleItem(el, { label, on, onChange: v => ch.setOpt(key, v) });
    sec(el, 'Sessions');
    flag('Session break lines', 'sessionBreaks', ch.s.sessionBreaks !== false);
    flag('Shade extended hours', 'shadeExtended', !!ch.s.shadeExtended);
    flag('Session colour bands', 'sessionBands', !!ch.s.sessionBands);
    flag('Closed, reopens in', 'closedNote', !!ch.s.closedNote);
    sep(el); sec(el, 'Time');
    flag('Keep time range when interval changes', 'keepRange', !!ch.s.keepRange);
    flag('12-hour clock', 'clock12', !!ch.s.clock12);
  });
}
