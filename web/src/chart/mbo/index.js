import { openDialog } from '../../ui/popover.js';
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
  // The ordinary MBO channel already carries iceberg/sweep/order events.
  // Keep it separate from the chart's trade, book and heat subscriptions.
  let update, dialog, closed = false, client;
  const key = root || symbol;
  function sync() {
    if (closed || kind === 'INDEX' || !enabled() || chart.app.replay?.active) {
      client?.close(); client = null;
      state = { ...state, events: [] };
      return;
    }
    if (client) return;
    client = createMboClient({ symbol: key, contract: symbol || key,
      subscribe: fn => feed.watch(key, { base: true }, frame => {
        if (frame.ch === 'error') {
          state = { ...state, reason: frame.reason || frame.error || 'Disconnected' };
          update?.(state);
        } else fn(frame);
      }),
      onChange(next) {
        if (!Object.keys(next.tools).length) next.tools = state.tools || {};
        if (next.tools !== state.tools || next.mode !== state.mode || next.reason !== state.reason) update?.(next);
        state = next;
        chart.invalidate();
      },
    });
  }
  function settings(host) {
    update = controls(host, options, value => {
      saveSettings(value);
      sync();
      chart.invalidate();
    });
    update(state);
    if (kind === 'INDEX') return;
    feed.capabilities(key).then(caps => {
      if (closed) return;
      state = { ...state, tools: caps.tools, mode: caps.mode, reason: caps.reason || '' };
      update?.(state);
    }, () => {
      if (!closed) update?.({ mode: 'unavailable', reason: 'Cannot load order flow capabilities' });
    });
  }
  if (container) settings(container);
  sync();
  const offHeat = chart.sym.on('heat', c => { if (options.absorption) zones.add(c); });
  const offBar = chart.series.on('update', appended => {
    if (!appended || !options.absorption || typeof chart.s.tf === 'string') return;
    const bar = chart.bars.at(-2);
    if (bar) zones.finish(bar, bar.t + chart.tfms, chart.bars.at(-1).t, chart.tick);
  });
  return {
    openSettings() {
      if (closed || dialog || container) return;
      dialog = openDialog((d, close) => {
        d.classList.add('card');
        d.setAttribute('aria-label', 'Order flow marks');
        d.innerHTML = '<div class="dlg-head">Order flow marks</div><div class="mark-fields"></div><div class="dlg-foot"><button class="btn primary">Done</button></div>';
        d.querySelector('button').onclick = close;
        const fields = d.querySelector('.mark-fields');
        fields.style.cssText = 'display:grid;gap:14px;padding:18px;max-height:60vh;overflow:auto';
        settings(fields);
        for (const row of fields.children) {
          row.style.cssText = 'display:grid;grid-template-columns:1fr minmax(0,110px);gap:4px 12px;align-items:center';
          row.querySelector('small').style.cssText = 'grid-column:1/-1;color:var(--text-muted)';
        }
      }, { width: 430, onClose() { dialog = null; update = null; } });
    },
    // Reuse base-resolution history only. Coarser columns store maxima,
    // which cannot establish whether resting liquidity survived.
    history(cols, res) {
      if (!options.absorption || typeof chart.s.tf === 'string' || res !== 1000 || !cols.length || !chart.bars.length) return;
      const source = new Map(cols.map(c => [c.t, c]));
      const asOf = chart.bars.at(-1).t;
      for (const bar of chart.bars) {
        const end = bar.t + chart.tfms;
        if (source.has(bar.t) && source.has(end - res)) zones.finish(bar, end, asOf, chart.tick, source);
      }
    },
    draw(ctx, pane, a, b) {
      hits = [];
      sync();
      if (!client || !pane || kind === 'INDEX' || !chart.bars[a] || !chart.bars[b] || !enabled()) return;
      const from = chart.bars[a].t, to = chart.bars[b].t + chart.tfms - 1;
      client.setRange(from, to);
      const events = options.absorption ? zones.between(from, to).concat(state.events) : state.events;
      hits = drawMarks(ctx, { x: t => chart.xAtTime(t), y: pt => chart.y(pane, pt * chart.tick),
        top: pane.top, height: pane.h, width: chart.plotW,
        price: pt => (pt * chart.tick).toFixed(chart.decimals) }, { ...state, events }, options);
    },
    tooltip(ctx) { drawTooltip(ctx, hits, chart.mouse, chart.plotW, chart.plotH); },
    close() { closed = true; dialog?.close(); offHeat(); offBar(); client?.close(); container?.replaceChildren(); },
  };
}
