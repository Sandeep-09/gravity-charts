import { T } from '../../chart/theme.js';
import { store } from '../../util.js';

export const names = {
  bids: 'Bids', buy: 'Buys', price: 'Price', sell: 'Sells', asks: 'Asks', delta: 'Delta',
  volume: 'Session volume', flow: 'Pulling / stacking', recent: 'Recent trades', count: 'Order count',
};
const layouts = {
  Classic: ['bids', 'buy', 'price', 'sell', 'asks', 'delta'],
  Profile: ['buy', 'price', 'sell', 'volume', 'delta', 'recent'],
  'Book delta': ['bids', 'price', 'asks', 'flow', 'count'],
};
function preset(name) {
  const columns = layouts[name];
  return {
    columns, order: [...new Set([...columns, ...Object.keys(names)])],
    delta: 'Row %', paired: false, step: 1, height: 20, window: 5000,
    detail: name === 'Book delta', reload: false, outline: name === 'Profile',
    lot: 50, large: 500, heat: 'Sides', sensitivity: 100, colors: {},
  };
}
export const readSettings = () => ({ ...preset('Classic'), ...store.get('domLadder', {}) });

export function palette(s) {
  const [bid, ask] = { Sides: [T.up, T.down], Cool: [T.line1, T.line5], Warm: [T.line2, T.line7] }[s.heat];
  return {
    background: T.bg, text: T.text, muted: T.text2, grid: T.border, last: T.timeHover,
    bid, ask, buy: T.up, sell: T.down, poc: T.vpPoc, area: T.line1, outline: T.axisMajor,
    lot: T.warn, imbalance: T.fpBuyImb, large: T.line4, reload: T.line5, single: T.line2,
    ...s.colors[T.name],
  };
}

export function element(parent, tag, text, style) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (style) node.style.cssText = style;
  parent.append(node);
  return node;
}
export const field = 'background:var(--bg-page);border:1px solid var(--border-3);border-radius:5px;padding:3px 6px;';
export function button(parent, text, action, reason = '') {
  const b = element(parent, 'button', text, field);
  b.onclick = action;
  b.disabled = !!reason;
  if (reason) { b.title = reason; b.style.opacity = '.5'; }
  return b;
}
export function select(parent, label, options, current, change) {
  const input = element(parent, 'select', null, field);
  input.setAttribute('aria-label', label);
  for (const value of options) input.add(new Option(value, value));
  input.value = current;
  input.onchange = () => change(options[input.selectedIndex]);
  return input;
}

export function settings(dom, parent) {
  const s = dom.s;
  parent.replaceChildren();
  const row = title => {
    const line = element(parent, 'div', null, 'display:flex;align-items:center;gap:6px;min-height:30px');
    if (title) element(line, 'span', title, 'flex:1');
    return line;
  };
  const note = text => element(parent, 'p', text, 'color:var(--text-muted);margin:4px 0 8px;line-height:1.5');
  const section = text => element(parent, 'h4', text, 'margin:14px 0 5px;border-top:1px solid var(--border);padding-top:10px');
  const apply = next => { dom.s = next; dom.changed(); };
  const choose = (key, label, options) => select(row(label), label, options, s[key], v => {
    s[key] = v;
    if (key === 'heat') {
      const colors = s.colors[T.name];
      if (colors) { delete colors.bid; delete colors.ask; }
    }
    dom.changed(key === 'heat');
  });
  const toggle = (line, label, checked, change, reason) => {
    const wrap = element(line, 'label', null, 'flex:1;display:flex;align-items:center;gap:6px');
    const box = element(wrap, 'input');
    box.type = 'checkbox'; box.checked = checked; box.disabled = !!reason;
    box.onchange = () => change(box.checked);
    wrap.append(label);
    if (reason) { wrap.title = reason; wrap.style.opacity = '.55'; }
  };
  const saved = store.get('domPresets', []);
  const list = row('Preset');
  select(list, 'Load preset', ['Choose…', ...Object.keys(layouts), ...saved.map(p => '★ ' + p.name)], 'Choose…', value => {
    if (value.startsWith('★ ')) apply(saved.find(p => p.name === value.slice(2)).settings);
    else if (Object.hasOwn(layouts, value)) apply(preset(value));
  });
  const save = row();
  const name = element(save, 'input', null, field + 'flex:1;min-width:0');
  name.placeholder = 'Preset name'; name.maxLength = 36; name.setAttribute('aria-label', name.placeholder);
  button(save, 'Save', () => {
    const value = name.value.trim();
    if (!value) return name.focus();
    if (store.set('domPresets', [...saved.filter(p => p.name !== value), { name: value, settings: s }])) settings(dom, parent);
    else note('Could not save this preset.');
  });

  section('Columns · left to right');
  for (const [i, key] of s.order.entries()) {
    const line = row();
    const reason = dom.reason(key);
    toggle(line, names[key], s.columns.includes(key), on => {
      s.columns = on ? [...s.columns, key] : s.columns.filter(k => k !== key);
      dom.changed();
    }, reason || (s.columns.length === 1 && s.columns.includes(key) ? 'Keep one column' : ''));
    for (const d of [-1, 1]) {
      const b = button(line, d < 0 ? '↑' : '↓', () => {
        const j = i + d;
        [s.order[i], s.order[j]] = [s.order[j], s.order[i]];
        dom.changed();
        parent.querySelector('[aria-label="' + b.ariaLabel + '"]')?.focus();
      }, !s.order[i + d] && 'End of list');
      b.ariaLabel = 'Move ' + names[key] + (d < 0 ? ' left' : ' right');
    }
    if (reason && !dom.index) note(reason);
  }
  if (dom.index) note('Index · price only');
  section('Ladder');
  choose('step', 'Ticks per row', [1, 2, 4, 5, 10, 20, 50]);
  choose('height', 'Row height (px)', [16, 20, 24, 30]);
  if (!dom.index) {
    choose('delta', 'Trade delta', ['Row %', 'Row', 'Cumulative']);
    note('Cumulative delta runs from low to high. Grouped prices show the lowest tick.');
    for (const [key, label] of [['paired', 'Pair buys and sells'], ['outline', 'Full session outline'], ['reload', 'Iceberg reloads']]) {
      toggle(row(), label, s[key], on => {
        s[key] = on;
        const required = { paired: ['buy', 'sell'], outline: ['volume'], reload: ['price'] };
        if (on) s.columns = [...new Set([...s.columns, ...required[key]])];
        dom.changed();
      }, dom.reason(key));
      if (dom.reason(key)) note(dom.reason(key));
    }
    button(row(), dom.anchor ? 'Restore session volume' : 'Anchor volume from now', () => dom.reanchor());
    if (!dom.reason('flow')) {
      choose('window', 'Flow window (ms)', [1000, 5000, 30000]);
      toggle(row(), 'Book delta · show added / pulled / net', s.detail, on => {
        s.detail = on;
        if (on && !s.columns.includes('flow')) s.columns.push('flow');
        dom.changed();
      });
      button(row(), 'Price history', () => dom.history(dom.center));
      note('Enable Pulling / stacking for live net size. Select a ladder row for history at its price.');
    }
    section('Marks');
    for (const [key, label] of [['lot', 'Large lot ≥'], ['large', 'Large volume ≥']]) {
      const input = element(row(label), 'input', null, field + 'width:80px');
      input.type = 'number'; input.min = 1; input.value = s[key]; input.setAttribute('aria-label', label);
      input.onchange = () => { input.value = s[key] = Math.max(1, Math.round(+input.value)); dom.changed(false); };
    }
    note('Underlines mark 3× diagonal trade imbalances. ◆ marks large volume, R a reload and • one unit at a session extreme. The strongest profile bar marks POC. Shading covers 70% of volume.');
    choose('heat', 'Depth heat', ['Sides', 'Cool', 'Warm']);
    const slider = element(row('Sensitivity'), 'input');
    slider.type = 'range'; slider.min = 20; slider.max = 300; slider.value = s.sensitivity;
    slider.setAttribute('aria-label', 'Heat sensitivity');
    slider.oninput = () => { s.sensitivity = +slider.value; dom.changed(false); };
  }
  section('Colours · ' + T.name);
  button(row(), 'Reset colours', () => { delete s.colors[T.name]; dom.changed(); });
  for (const [key, color] of Object.entries(palette(s))) {
    const input = element(row(key), 'input');
    input.type = 'color'; input.value = color; input.setAttribute('aria-label', key + ' colour');
    input.onchange = () => { (s.colors[T.name] ||= {})[key] = input.value; dom.changed(false); };
  }
}
