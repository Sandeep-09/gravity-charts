import { T } from '../theme.js';
import { store } from '../../util.js';
import { available, createMboSource } from '../../data/mbo-tools.js';
import { depthSeries } from './model.js';
import { drawDepth, drawMarks, tooltip } from './draw.js';

export const settings = [
  { name: 'large', label: 'Large orders' },
  { name: 'strong', label: 'Strong levels' },
  { name: 'stopruns', label: 'Stop runs · estimate' },
  { name: 'depth', label: 'Filtered depth' },
].map(d => ({ ...d, type: 'boolean', default: false })).concat([
  { name: 'min', label: 'Minimum size', type: 'number', min: 0, default: 10 },
  { name: 'max', label: 'Maximum size (blank for any)', type: 'number', min: 0, default: null },
]);

function controls(container, values, change) {
  const rows = settings.map(d => {
    const label = document.createElement('label'), title = document.createElement('span');
    const input = document.createElement('input'), hint = document.createElement('small');
    const numeric = d.type === 'number';
    input.name = d.name;
    input.type = numeric ? 'number' : 'checkbox';
    if (numeric) {
      input.min = d.min;
      input.required = d.name === 'min';
      input.value = values[d.name] ?? '';
    } else input.checked = values[d.name];
    input.onchange = () => {
      input.setCustomValidity('');
      const value = numeric ? (input.value === '' ? null : input.valueAsNumber) : input.checked;
      const next = { ...values, [d.name]: value };
      if (numeric && next.max != null && next.max < next.min) input.setCustomValidity('Maximum must be at least the minimum');
      if (!input.reportValidity()) {
        input.value = values[d.name] ?? '';
        input.setCustomValidity('');
        return;
      }
      values[d.name] = value;
      change();
    };
    label.append(title, ' ', input, ' ', hint);
    container.append(label);
    return { title, input, hint, d, tool: numeric ? 'depth' : d.name };
  });
  return (caps, notes) => {
    for (const { title, input, hint, d, tool } of rows) {
      const info = caps?.tools?.[tool];
      input.disabled = !available(caps, tool);
      title.textContent = tool === 'large' && info?.mode === 'estimate' ? 'Large levels · estimate' : d.label;
      if (tool === d.name) hint.textContent = input.disabled
        ? info?.reason || caps?.reason || (caps ? 'Unavailable' : 'Checking availability')
        : notes[tool] || '';
    }
  };
}

const shared = createMboSource();
const eventTool = { large: 'large', stoprun: 'stopruns' };
const empty = () => ({ events: new Map(), resting: new Set(), levels: [], depth: depthSeries(), now: 0 });

// Mount per chart attachment. Pass a chart-slot key, or null for ephemeral settings.
export function mountMboTools(chart, container, { source = shared, storageKey = null, initial } = {}) {
  const values = Object.fromEntries(settings.map(d => [d.name, d.default]));
  const saved = initial ?? (storageKey && store.get(storageKey, {}));
  for (const d of settings) {
    const value = saved?.[d.name];
    if (d.type === 'boolean' ? typeof value === 'boolean' : Number.isSafeInteger(value) && value >= 0)
      values[d.name] = value;
  }
  if (values.max != null && values.max < values.min) values.max = null;
  const symbol = chart.s.root;
  let caps, range, state = empty(), hits = [], notes = {}, stop, request, onFrame, closed = false;
  const enabled = tool => values[tool] && available(caps, tool);
  let dialog, loading = false;
  function changed() {
    if (storageKey) store.set(storageKey, values);
    subscribe();
  }
  let update = container && controls(container, values, changed);
  function paint() { update?.(caps, notes); chart.invalidate(); }

  function reload() {
    request?.abort();
    onFrame = null;
    state = empty();
    hits = [];
    notes = {};
    paint();
    if (!range || closed || !settings.some(d => enabled(d.name))) return;
    request = new AbortController();
    const { signal } = request;
    const { from, to } = range;
    state.estimate = caps?.tools?.large?.mode === 'estimate';
    const tasks = new Map();
    // Collapse bursts into one outstanding snapshot and one trailing refresh.
    async function load(path, args, tools, apply) {
      if (tasks.has(path)) { tasks.set(path, true); return; }
      do {
        tasks.set(path, false);
        try {
          const data = await source.get(path, { symbol, ...args }, signal);
          if (signal.aborted) return;
          if (tasks.get(path)) continue;
          if (data.mode === 'unavailable') {
            const next = { ...caps.tools };
            for (const tool of tools) next[tool] = { mode: 'unavailable', reason: data.reason };
            caps = { ...caps, tools: next };
            subscribe();
            return;
          }
          for (const tool of tools) notes[tool] = data.ready === false || data.recording === false
            ? data.reason || 'Book unavailable' : data.truncated ? 'History truncated' : '';
          apply(data);
        } catch (error) {
          if (signal.aborted) return;
          for (const tool of tools) notes[tool] = error.message;
          apply({});
        }
        paint();
      } while (tasks.get(path) && !signal.aborted);
      tasks.delete(path);
    }

    function current(tool) {
      load(tool, {}, [tool], data => {
        const ready = data.ready && data.mode !== 'unavailable';
        state.now = Math.max(state.now, data.t || 0);
        if (tool === 'strong') {
          state.levels = ready ? data.levels.filter(e => e.active) : [];
        } else {
          state.resting.clear();
          if (ready) for (const e of data.orders) {
            const prior = state.events.get(e.id);
            if (!e.active || prior?.t2 > e.t2 || (prior?.t2 === e.t2 && !prior.active)) continue;
            state.events.set(e.id, e);
            state.resting.add(e.id);
          }
        }
      });
    }
    function merge(e, live) {
      if (!enabled(eventTool[e.k])) return;
      const prior = state.events.get(e.id);
      if (prior && (prior.t2 > e.t2 || (!live && prior.t2 === e.t2))) return;
      if ((e.t <= to && e.t2 >= from) || e.active) state.events.set(e.id, e);
      else state.events.delete(e.id);
      if (e.k === 'large' && !e.active) state.resting.delete(e.id);
    }
    const kinds = Object.keys(eventTool).filter(k => enabled(eventTool[k]));
    if (kinds.length) load('events', { kinds: kinds.join(','), from, to }, kinds.map(k => eventTool[k]),
      data => { for (const e of data.events || []) merge(e, false); });
    for (const k of ['large', 'strong']) if (enabled(k)) current(k);
    if (enabled('depth')) load('depth/history', { from, to, res: 1000, min: values.min, max: values.max }, ['depth'],
      data => { if (data.recording !== false) state.depth.history(data.cols || []); });

    onFrame = frame => {
      if (frame.view === 'depth' && enabled('depth')) {
        if (frame.data.mode === 'unavailable') {
          caps = { ...caps, tools: { ...caps.tools, depth: frame.data } };
          subscribe();
          return;
        }
        state.depth.live(frame.data);
        chart.invalidate();
      }
      const refresh = new Set();
      let changed = false;
      for (const e of frame.events || []) {
        if (e.k === 'reset') { reload(); return; }
        if (e.k === 'strong' && enabled('strong')) {
          if (!e.active) state.levels = state.levels.filter(v => v.id !== e.id);
          refresh.add('strong');
        } else if (e.k === 'large' && enabled('large')) {
          merge(e, true);
          if (e.active && !state.resting.has(e.id)) refresh.add('large');
        } else if (e.k === 'stoprun' && enabled('stopruns')) merge(e, true);
        else continue;
        state.now = Math.max(state.now, e.t2);
        changed = true;
      }
      for (const k of refresh) current(k);
      if (changed) chart.invalidate();
    };
  }

  function subscribe() {
    stop?.();
    reload();
    const options = {};
    const kinds = ['large', 'strong'].filter(enabled);
    if (enabled('stopruns')) kinds.push('stoprun');
    if (kinds.length) options.kinds = kinds;
    if (enabled('depth')) options.depth = { min: values.min, max: values.max, ticks: 100 };
    if (!Object.keys(options).length) return;
    stop = source.watch(symbol, options, frame => {
      if (frame.full) {
        caps = frame;
        reload();
      } else if (frame.ch === 'error') {
        request?.abort();
        onFrame = null;
        state = empty();
        hits = [];
        for (const k of Object.keys(values)) notes[k] = frame.reason || frame.message || 'Subscription failed';
        paint();
      } else onFrame?.(frame);
    });
  }

  function discover() {
    update?.(caps, notes);
    if (loading || caps) return;
    if (chart.sym.meta.kind === 'INDEX') {
      caps = { mode: 'unavailable', reason: 'Index has price only' };
      paint();
      return;
    }
    loading = true;
    source.capabilities(symbol).then(result => {
      if (closed) return;
      loading = false;
      caps = result;
      subscribe();
    }, error => {
      loading = false;
      if (!closed) update?.({ mode: 'unavailable', reason: error.message }, notes);
    });
  }
  if (container || Object.values(values).includes(true)) discover();

  // Without an inline host, defer both the dialog and capability lookup until opened.
  function openSettings() {
    if (container || closed) return;
    if (!dialog) {
      dialog = document.createElement('dialog');
      const title = document.createElement('h3'), rows = document.createElement('div');
      title.textContent = 'Order book marks';
      rows.style.cssText = 'display:grid;gap:12px;margin-bottom:16px';
      const done = document.createElement('button');
      done.textContent = 'Done';
      done.onclick = () => dialog.close();
      dialog.append(title, rows, done);
      chart.el.append(dialog);
      update = controls(rows, values, changed);
    }
    dialog.style.cssText = 'background:' + T.bg + ';color:' + T.text + ';border:1px solid ' + T.border;
    discover();
    dialog.showModal();
  }

  let view;
  return {
    openSettings,
    depth(ctx, pane, a, b) {
      hits = [];
      view = null;
      if (!pane || !chart.bars[a] || !chart.bars[b]) return;
      const from = chart.bars[a].t, to = chart.bars[b].t + chart.tfms - 1;
      if (range?.from !== from || range.to !== to) {
        range = { from, to };
        if (settings.some(d => enabled(d.name))) reload();
      }
      view = { from, to, top: pane.top, height: pane.h, width: chart.plotW, axis: chart.W-chart.plotW,
        x: t => chart.xAtTime(t), y: pt => chart.y(pane, pt*chart.tick),
        price: pt => (pt*chart.tick).toFixed(chart.decimals) };
      if (enabled('depth')) drawDepth(ctx, view, state.depth.columns);
    },
    marks(ctx) {
      if (!view || !(state.events.size || state.levels.length)) return;
      state.now = Math.max(state.now, chart.sym.lastTs || 0);
      hits = drawMarks(ctx, view, state);
    },
    tooltip(ctx) { tooltip(ctx, hits, chart); },
    close() { closed = true; request?.abort(); stop?.(); dialog?.remove(); container?.replaceChildren(); },
  };
}
