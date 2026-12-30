import { createMboClient } from '../../data/mbo.js';
import { capability, drawMarks, drawTooltip, readSettings, saveSettings } from './marks.js';
import { absorptionZones } from './rules.js';

// Native controls for a host settings container. No markup from the feed.
export function controls(container, options, change) {
  const rows = [];
  function add(key, title, tool = key, choices) {
    const row = document.createElement('label');
    const input = document.createElement(choices ? 'select' : 'input');
    const hint = document.createElement('small');
    if (choices) {
      for (const [value, name] of Object.entries(choices)) input.add(new Option(name, value));
      input.value = options[key];
    } else if (typeof options[key] === 'number') {
      input.type = 'number';
      input.min = '0';
      if (key === 'minConf') { input.max = '1'; input.step = '0.01'; }
      input.required = true;
      input.value = options[key];
    } else {
      input.type = 'checkbox';
      input.checked = options[key];
    }
    input.addEventListener('change', () => {
      if (!input.reportValidity()) return;
      options[key] = choices ? input.value : input.type === 'number' ? input.valueAsNumber : input.checked;
      change(options);
    });
    row.append(title + ' ', input, ' ', hint);
    container.append(row);
    rows.push({ input, hint, tool });
  }
  add('icebergs', 'Icebergs', 'icebergs', { off: 'Off', line: 'Line', count: 'Line with count', dots: 'Dots' });
  add('minConf', 'Minimum confidence', 'icebergs');
  add('badge', 'Axis badge', 'icebergs');
  add('sweeps', 'Sweeps');
  add('orders', 'Joined orders');
  add('minSize', 'Minimum size', 'orders');
  add('absorption', 'Absorption');
  return state => {
    for (const { input, hint, tool } of rows) {
      const { disabled, reason } = capability(tool, state);
      input.disabled = disabled;
      hint.textContent = reason;
    }
  };
}

// Heat columns are one-second book snapshots. Finalize once the next bar
// exists. Discard late samples for finalized bars and bound retained history.
export function zoneHistory() {
  const columns = new Map(), closed = new Map();
  function put(map, key, value, max) {
    map.set(key, value);
    if (map.size > max) map.delete(map.keys().next().value);
  }
  return {
    add(c) { put(columns, c.t, c, 3600); },
    finish(bar, end, asOf, tick, source = columns) {
      if (!bar || closed.has(bar.t) || !(asOf >= end)) return;
      const samples = [];
      for (let t = bar.t; t < end; t += 1000) {
        if (!source.has(t)) break;
        samples.push(source.get(t));
      }
      const fp = bar.fpDirty && bar.fpm ? Array.from(bar.fpm, ([pt, row]) => [pt, ...row]) : bar.fp;
      put(closed, bar.t, absorptionZones({ ...bar, fp }, samples, { end, asOf, tick }), 2000);
    },
    between(from, to) {
      const out = [];
      for (const [t, zones] of closed) if (t >= from && t <= to) out.push(...zones);
      return out;
    },
  };
}

// Mount once per Chart.attach. Pass an optional settings element owned by this chart.
export function mountMbo(chart, feed, container) {
  const { symbol, root, kind, mbo } = chart.sym.meta;
  const options = readSettings();
  const enabled = () => options.icebergs !== 'off' || options.orders || options.sweeps || options.absorption;
  const zones = zoneHistory();
  let hits = [], state = { events: [], mode: kind === 'INDEX' ? 'unavailable' : null,
    tools: mbo, reason: kind === 'INDEX' ? 'Index has price only' : '' };
  const update = container && controls(container, options, value => {
    saveSettings(value);
    chart.invalidate();
  });
  update?.(state);
  const client = createMboClient({ symbol: root || symbol, contract: symbol,
    subscribe: fn => feed.on('mbo', fn),
    onChange(next) {
      if (kind === 'INDEX') return;
      if (!Object.keys(next.tools).length && mbo) next.tools = mbo;
      if (next.tools !== state.tools || next.mode !== state.mode || next.reason !== state.reason) update?.(next);
      state = next;
      if (enabled()) chart.invalidate();
    },
  });
  const offHeat = chart.sym.on('heat', c => { if (options.absorption) zones.add(c); });
  const offBar = chart.series.on('update', appended => {
    if (!appended || !options.absorption) return;
    const bar = chart.bars.at(-2);
    if (bar) zones.finish(bar, bar.t + chart.tfms, chart.bars.at(-1).t, chart.tick);
  });
  return {
    // Reuse base-resolution history only. Coarser columns store maxima,
    // which cannot establish whether resting liquidity survived.
    history(cols, res) {
      if (!options.absorption || res !== 1000 || !cols.length || !chart.bars.length) return;
      const source = new Map(cols.map(c => [c.t, c]));
      const asOf = chart.bars.at(-1).t;
      for (const bar of chart.bars) {
        const end = bar.t + chart.tfms;
        if (source.has(bar.t) && source.has(end - res)) zones.finish(bar, end, asOf, chart.tick, source);
      }
    },
    draw(ctx, pane, a, b) {
      hits = [];
      if (!pane || kind === 'INDEX' || !chart.bars[a] || !chart.bars[b] || !enabled()) return;
      const from = chart.bars[a].t, to = chart.bars[b].t + chart.tfms - 1;
      client.setRange(from, to);
      const events = options.absorption ? zones.between(from, to).concat(state.events) : state.events;
      hits = drawMarks(ctx, { x: t => chart.xAtTime(t), y: pt => chart.y(pane, pt * chart.tick),
        top: pane.top, height: pane.h, width: chart.plotW,
        price: pt => (pt * chart.tick).toFixed(chart.decimals) }, { ...state, events }, options);
    },
    tooltip(ctx) { drawTooltip(ctx, hits, chart.mouse, chart.plotW, chart.plotH); },
    close() { offHeat(); offBar(); client.close(); container?.replaceChildren(); },
  };
}
