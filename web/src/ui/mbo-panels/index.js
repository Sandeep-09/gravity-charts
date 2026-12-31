import { store, fmtHMS } from '../../util.js';
import { BLOCKS, LIMIT, placement, weightedBook, mergePoints, segments, selectLarge, updateEvents } from './model.js';

const names = {
  queue:'Order queue', liquidity:'Liquidity', large:'Large orders', strong:'Strong levels',
  tools:'Book capabilities', depth:'Size-filtered depth', alerts:'Alert inputs', stopruns:'Stop runs',
  icebergs:'Icebergs', sweeps:'Sweeps', flow:'Pulling and stacking', orders:'Joined fills',
};
const node = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
};
const sideName = s => s === 1 ? 'Bid' : 'Ask';
const age = ms => ms == null ? 'unknown' : ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' s';
const missing = { mode:'unavailable', reason:'No capability reported.' };

class Panel {
  constructor(dock, kind, source = dock.app.mboSource) {
    this.dock = dock;
    this.app = dock.app;
    this.source = source;
    this.kind = kind;
    this.id = 'mbo-' + kind;
    this.el = node('section', null, 'panel mbo-panel');
    this.el.setAttribute('aria-label', names[kind]);
    this.el.innerHTML = `<div class="panel-head"><span class="panel-title"></span><span class="sp"></span>
      <button aria-label="Add a panel below">+</button><button aria-label="Close panel">×</button></div>
      <div class="mbo-scroll"><div class="mbo-mode"></div><form></form>
      <div class="mbo-note" role="status"></div><div class="mbo-data"></div></div>`;
    this.el.querySelector('.panel-title').textContent = names[kind];
    const [split, close] = this.el.querySelectorAll('button');
    split.onclick = () => this.app.openPanelsMenu(split);
    close.onclick = () => this.app.togglePanel(this.id, false);
    this.mode = this.el.querySelector('.mbo-mode');
    this.form = this.el.querySelector('form');
    this.note = this.el.querySelector('.mbo-note');
    this.body = this.el.querySelector('.mbo-data');
    this.visibility = () => {
      if (document.hidden || !this.el.getClientRects().length || getComputedStyle(this.el).visibility === 'hidden') this.stop();
      else if (this.root && !this.controller) this.start();
    };
    document.addEventListener('visibilitychange', this.visibility);
    this.observer = new ResizeObserver(this.visibility);
    this.observer.observe(this.el);
    this.attributes = new MutationObserver(this.visibility);
    this.attributes.observe(this.el, { attributes:true, attributeFilter:['hidden','class','style'] });
  }
  setRoot(root) {
    this.stop();
    this.root = root;
    this.place = null;
    this.inspection = null;
    this.filters = {};
    this.tick = null;
    this.data = this.tools = null;
    this.form.replaceChildren();
    this.body.replaceChildren();
    this.visibility();
  }
  stop() {
    this.controller?.abort();
    this.controller = null;
    this.unwatch?.();
    this.unwatch = null;
    clearTimeout(this.timer);
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }
  destroy() {
    this.observer.disconnect();
    this.attributes.disconnect();
    document.removeEventListener('visibilitychange', this.visibility);
    this.stop();
    this.el.remove();
  }
  schedule() {
    if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); });
  }
  async start() {
    this.stop();
    const { signal } = this.controller = new AbortController();
    this.note.textContent = 'Loading…';
    this.form.hidden = true;
    this.mode.textContent = this.root;
    this.body.replaceChildren();
    this.data = null;
    this.events = [];
    this.points = [];
    try {
      const caps = await this.source.capabilities(this.root);
      if (signal.aborted) return;
      this.tools = caps.tools ?? caps;
      this.note.textContent = '';
      if (this.kind === 'tools') return this.render();
      const cap = this.tools[this.kind] ?? missing;
      this.mode.textContent = [this.root, cap.mode, cap.reason].filter(Boolean).join(' · ');
      this.form.hidden = cap.mode === 'unavailable';
      if (this.form.hidden) return;
      this.estimate = cap.mode === 'estimate';
      if (this.estimate && this.kind === 'liquidity') {
        this.filters = { ticks:this.filters.ticks };
        this.form.querySelectorAll('[name=minimum],[name=maximum]').forEach(n => n.parentElement.remove());
      }
      this.controls();
      const get = (path, params = {}) => this.source.get('/api/' + path, { symbol:this.root, ...params }, signal);
      if (this.filters.ticks) return this.sample(get, signal);
      const options = this.options();
      let loading = true, pending = [], opened = false;
      const receive = frame => {
        if (signal.aborted) return;
        if (frame.error || frame.ch === 'error') {
          this.note.textContent = frame.reason || frame.message || 'Subscription unavailable.';
          return;
        }
        if (frame.full || frame.events?.some(e => e.k === 'reset')) {
          if (opened || !frame.full) { this.start(); return; }
          opened = true;
          if (frame.tools?.[this.kind]?.mode === 'unavailable') {
            this.mode.textContent = this.root + ' · unavailable · ' + frame.tools[this.kind].reason;
            this.form.hidden = true;
            this.data = null;
            this.body.replaceChildren();
            this.stop();
            return;
          }
        }
        if (frame.view !== this.kind && !frame.events?.some(e => e.k === this.kind)) return;
        if (loading) {
          pending.push(frame);
          if (pending.length > LIMIT) pending.shift();
        } else this.accept(frame);
      };
      const stop = this.source.watch(this.root, options, receive);
      if (signal.aborted) { stop(); return; }
      this.unwatch = stop;
      await this.load(get, options, signal);
      if (signal.aborted) return;
      if (this.data?.mode === 'unavailable') {
        this.mode.textContent = this.root + ' · unavailable · ' + this.data.reason;
        this.form.hidden = true;
        this.stop();
        return;
      }
      if (options.kinds && this.data.ready === false) {
        this.timer = setTimeout(() => this.start(), 3000);
      }
      loading = false;
      for (const frame of pending) this.accept(frame);
      pending = [];
      this.schedule();
    } catch (error) {
      if (!signal.aborted) {
        this.note.textContent = error.message || 'Data unavailable.';
        const retry = node('button', 'Retry');
        retry.onclick = () => this.start();
        this.note.append(' ', retry);
        this.stop();
      }
    }
  }
  accept(frame) {
    if (frame.view === this.kind) {
      const d = frame.data;
      if (d.t < this.data?.t) return;
      this.data = d;
      if (this.kind === 'liquidity') {
        const point = d.ready === false ? [d.t,null,null,null] : [d.t,d.bid,d.ask,d.imb];
        this.points = mergePoints(this.points, [point]);
      }
    } else this.events = updateEvents(this.events, frame.events, this.kind);
    this.schedule();
  }
  render() {
    const focused = document.activeElement;
    const key = this.body.contains(focused) && focused.dataset.key;
    this.body.replaceChildren();
    if (this.data?.mode === 'unavailable' || (this.data?.ready === false && this.kind !== 'liquidity')) {
      this.body.textContent = this.data.reason || 'Waiting for a known book.';
      return;
    }
    if (this.kind === 'tools' ? this.tools : this.data) this.draw();
    if (key) [...this.body.querySelectorAll('[data-key]')].find(n => n.dataset.key === key)?.focus({preventScroll:true});
  }
  price(pt) { return (pt * this.tick).toFixed(String(this.tick).split('.')[1]?.length ?? 0); }
}

export class CapabilitiesPanel extends Panel {
  constructor(dock, source) { super(dock, 'tools', source); }
  draw() {
    for (const [key, cap] of Object.entries(this.tools)) {
      const row = node('div', null, 'mbo-tool');
      row.append(node('b', names[key] || key), node('span', cap.mode), node('small', cap.reason));
      this.body.append(row);
    }
  }
}

export class QueuePanel extends Panel {
  constructor(dock, source) { super(dock, 'queue', source); }
  controls() {
    if (this.form.childElementCount) return;
    this.form.innerHTML = `<label>Shade by<select name="shade"><option>Size</option><option>Age</option></select></label>
      <label>Side<select name="side"><option value="1">Bid</option><option value="-1">Ask</option></select></label>
      <label>Price<input name="price" type="number" required step="any"></label>
      <label>Time (UTC, blank for now)<input name="when" type="datetime-local" step="0.001"></label>
      <button>Volume ahead</button><small>Hypothetical only · No orders are sent</small>`;
    const f = this.form.elements;
    f.shade.value = store.get('mboShade', 'Size');
    f.shade.onchange = () => { store.set('mboShade', f.shade.value); this.schedule(); };
    this.form.onsubmit = e => {
      e.preventDefault();
      try {
        this.place = placement(+f.price.value, this.tick, +f.side.value, f.when.value);
        this.start();
      } catch (err) { this.note.textContent = err.message; }
    };
  }
  options() {
    const queue = { levels:10, orders:BLOCKS };
    if (this.place) queue.place = this.place;
    return { queue };
  }
  async load(get, {queue}, signal) {
    const params = { ...queue };
    if (this.place) {
      const {side, pt, t} = this.place;
      params.place = [side, pt, t].filter(v => v != null).join(',');
    }
    const d = await get('mbo/queue', params);
    if (signal.aborted) return;
    this.tick = d.tick;
    this.data = d;
  }
  draw() {
    const {a = [], b = [], place} = this.data;
    if (place && this.place) {
      const when = this.place.t == null ? 'now' : new Date(this.place.t).toISOString();
      const title = sideName(this.place.side) + ' ' + this.price(this.place.pt) + ' · ' + when;
      const result = place.ok ? `Volume ahead · ${place.ahead} in ${place.ordersAhead} orders · started at ${place.aheadAtStart}` +
        (place.complete === false ? ' · partial' : '') + (place.reached ? ' · reached' : '') : place.reason;
      this.body.append(node('div', title + ' · ' + result, 'mbo-result'));
    }
    const levels = [...a.slice(0,10).reverse().map(l => [l,-1]), ...b.slice(0,10).map(l => [l,1])];
    if (!levels.length) { this.body.append('No visible levels.'); return; }
    const byAge = this.form.elements.shade.value === 'Age';
    const metric = r => byAge ? r[2] ?? r[3] ?? 0 : r[1];
    const max = Math.max(1, ...levels.flatMap(([l]) => l.rows.slice(0,BLOCKS).map(metric)));
    this.body.append(node('small', 'Size / count · Front first · Stronger shading by ' + (byAge ? 'age' : 'size') + ' · up to ' + BLOCKS + ' blocks'));
    const tip = node('div', 'Focus a level or hover a block for details.', 'mbo-tip');
    tip.setAttribute('role', 'status');
    this.body.append(tip);
    for (const [l,side] of levels) {
      const row = node('button', null, 'mbo-level');
      row.dataset.key = side + '/' + l.pt;
      const label = sideName(side) + ' ' + this.price(l.pt);
      const summary = label + ' · ' + l.orders + ' orders · size ' + l.size + (l.complete === false ? ' · partial' : '');
      row.setAttribute('aria-label', summary + '. Arrow keys inspect orders. Enter selects price.');
      const blocks = node('span', null, 'mbo-blocks');
      const rows = l.rows.slice(0, BLOCKS);
      let index = 0;
      const inspect = i => {
        blocks.children[index]?.classList.remove('inspected');
        index = i;
        this.inspection = { key:row.dataset.key, index:i };
        blocks.children[i]?.classList.add('inspected');
        tip.textContent = blocks.children[i]?.title || summary;
      };
      rows.forEach((r, i) => {
        const block = node('i');
        block.style.opacity = .3 + .7 * metric(r) / max;
        block.title = summary + ' · #' + (i+1) + ' size ' + r[1] + ' · age ' +
          (r[2] == null ? 'at least ' + age(r[3]) : age(r[2]));
        block.onmouseenter = () => inspect(i);
        blocks.append(block);
      });
      row.onfocus = () => inspect(this.inspection?.key === row.dataset.key
        ? Math.max(0, Math.min(rows.length-1, this.inspection.index)) : 0);
      row.onkeydown = e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        inspect(Math.max(0, Math.min(rows.length-1, index + (e.key === 'ArrowLeft' ? -1 : 1))));
      };
      row.onclick = () => {
        this.form.elements.price.value = this.price(l.pt);
        this.form.elements.side.value = side;
        this.form.elements.when.focus();
      };
      row.append(node('span', label, 'mbo-' + sideName(side)), blocks,
        node('span', l.size + ' / ' + l.orders + (l.complete === false ? '*' : '')));
      this.body.append(row);
    }
  }
}

class ListPanel extends Panel {
  options() { return { kinds:[this.kind] }; }
  async load(get, options, signal) {
    const [d, history] = await Promise.all([
      get('mbo/' + this.kind),
      this.kind === 'large' ? get('mbo/events', { kinds:'large', limit:LIMIT }) : null,
    ]);
    if (signal.aborted) return;
    this.data = {ready:d.ready, mode:d.mode, reason:d.reason};
    this.tick = d.tick;
    // Only the current snapshot can confirm an active order after a restart.
    const ended = history?.events?.filter(e => !e.active && e.state !== 'resting') ?? [];
    this.events = updateEvents([], [...ended, ...(d.orders ?? d.levels ?? [])], this.kind);
  }
  draw() {
    const large = this.kind === 'large';
    const entries = large ? selectLarge(this.events, this.filters) : this.events;
    if (large && this.events.length === LIMIT) this.body.append(node('small', 'Filtering the newest ' + LIMIT + ' entries'));
    const columns = large ? ['Time', 'Side', 'Price', 'Peak', 'State'] : ['Side', 'Price', 'Orders', 'Oldest', 'Size'];
    const header = node('div', null, 'mbo-line');
    header.append(...columns.map(c => node('small', c)));
    this.body.append(header);
    if (!entries.length) this.body.append(large ? 'No matching entries.' : 'No active strong levels.');
    for (const e of entries) {
      const row = node(large ? 'button' : 'div', null, 'mbo-line');
      const side = sideName(e.side);
      if (large) {
        row.dataset.key = e.id;
        row.append(node('span', fmtHMS(e.t, this.app.tz)));
        row.onclick = () => this.goTo(e.t, e.pt * this.tick);
        row.title = 'Show on chart · Remaining ' + e.left;
      }
      row.append(node('span', side, 'mbo-' + side), node('span', this.price(e.pt)));
      if (large) row.append(node('span', e.size), node('span', e.state));
      else row.append(node('span', e.orders), node('span', age(e.oldest)), node('span', e.left));
      this.body.append(row);
    }
  }
}

export class StrongPanel extends ListPanel {
  constructor(dock, source) { super(dock, 'strong', source); }
  controls() {}
}

export class LargePanel extends ListPanel {
  constructor(dock, source, goTo = (t,p) => dock.app.focusTime(t,p)) {
    super(dock, 'large', source);
    this.goTo = goTo;
  }
  controls() {
    if (this.form.childElementCount) return;
    this.form.innerHTML = `<label>Min size<input name="minimum" type="number" min="0" value="0"></label>
      <label>Side<select name="side"><option value="">Both</option><option value="1">Bid</option><option value="-1">Ask</option></select></label>
      <label>State<select name="state"><option value="">All</option><option>resting</option><option>traded</option><option>pulled</option><option>unknown</option></select></label>`;
    if (this.estimate) this.form.append(node('small', 'Large levels · estimate · may contain multiple orders'));
    this.form.onsubmit = e => e.preventDefault();
    this.form.oninput = () => {
      const f = this.form.elements;
      this.filters = { min:+f.minimum.value, side:+f.side.value, state:f.state.value };
      this.schedule();
    };
    this.form.oninput();
  }
}

export class LiquidityPanel extends Panel {
  constructor(dock, source) { super(dock, 'liquidity', source); }
  controls() {
    if (this.form.childElementCount) return;
    this.form.innerHTML = `<label>Distance (ticks)<input type="number" name="ticks" min="1" max="100" placeholder="Default"></label>
      <button>Apply</button>`;
    if (!this.estimate && this.tools.depth?.mode !== 'unavailable') {
      this.form.querySelector('button').insertAdjacentHTML('beforebegin', `
        <label>Min size<input name="minimum" type="number" min="0"></label>
        <label>Max size<input name="maximum" type="number" min="1"></label>`);
    }
    this.form.onsubmit = e => {
      e.preventDefault();
      const f = this.form.elements;
      const min = Number(f.minimum?.value || 0), max = Number(f.maximum?.value) || null;
      if (max != null && min > max) { this.note.textContent = 'Maximum must be at least the minimum.'; return; }
      this.filters = { ticks:+f.ticks.value, min, max };
      this.start();
    };
  }
  options() {
    const {min, max} = this.filters;
    return { liquidity:min || max ? {min, max} : true };
  }
  async load(get, {liquidity}, signal) {
    const params = liquidity === true ? {} : {min:liquidity.min};
    if (liquidity.max != null) params.max = liquidity.max;
    const [history, d] = await Promise.all([get('mbo/liquidity/history', params), get('mbo/liquidity', params)]);
    if (signal.aborted) return;
    if (history.recording === false) this.note.textContent = history.reason;
    this.points = mergePoints(history.points ?? [], []);
    this.accept({view:'liquidity', data:d});
  }
  async sample(get, signal) {
    const {ticks, min, max} = this.filters;
    try {
      const book = await get('book', { depth:100, orders:min || max ? 1 : 0 });
      if (signal.aborted) return;
      const p = weightedBook(book, ticks, this.filters);
      this.note.textContent = p[1] == null ? 'Insufficient book data for this filter.' : 'Live book samples · custom distance';
      if (book.ts !== this.data?.t) {
        this.data = { t:book.ts, ticks };
        this.points = mergePoints(this.points, [p]);
        this.schedule();
      }
    } catch {
      if (signal.aborted) return;
      this.note.textContent = 'Book unavailable. Retrying…';
      this.points = mergePoints(this.points, [[Date.now(), null, null, null]]);
      this.schedule();
    }
    this.timer = setTimeout(() => this.sample(get, signal), 1000);
  }
  draw() {
    const points = this.points, latest = points.at(-1);
    const number = v => v == null ? '—' : v.toFixed(1);
    const imbalance = latest?.[3];
    const legend = node('div', null, 'mbo-legend');
    legend.append(node('b', 'Bid ' + number(latest?.[1]), 'mbo-Bid'),
      node('b', 'Ask ' + number(latest?.[2]), 'mbo-Ask'),
      node('b', 'Imbalance ' + (imbalance == null ? '—' : number(100*imbalance) + '%')));
    this.body.append(node('small', 'Weighted depth · ' + this.data.ticks + ' ticks · dashed ask'), legend);
    const runs = segments(points);
    if (!runs.length) { this.body.append('Waiting for two-sided depth.'); return; }
    const svg = tag => document.createElementNS('http://www.w3.org/2000/svg', tag);
    const plot = svg('svg');
    plot.setAttribute('viewBox', '0 0 360 200');
    plot.setAttribute('role','img');
    plot.setAttribute('aria-label','Weighted bid and ask above, imbalance from −100% to +100% below');
    const start = points[0][0], span = Math.max(1000, latest[0] - start);
    const peak = Math.max(...runs.flat().flatMap(p => [p[1],p[2]]));
    for (const y of [110,157]) {
      const line = svg('path');
      line.setAttribute('d', 'M0 ' + y + 'h360');
      plot.append(line);
    }
    for (const run of runs) {
      for (const i of [1,2,3]) {
        const line = svg('polyline');
        line.setAttribute('class', ['','mbo-Bid','mbo-Ask','mbo-imb'][i]);
        line.setAttribute('points', run.map(p => {
          const x = 2 + 356 * (p[0] - start) / span;
          const y = i === 3 ? 157 - 40*p[i] : 108 - 102*p[i]/(peak || 1);
          return x + ',' + y + (run.length === 1 ? ' ' + (x+1) + ',' + y : '');
        }).join(' '));
        plot.append(line);
      }
    }
    const axis = node('div', null, 'mbo-legend');
    axis.append(node('small', fmtHMS(start,this.app.tz)), node('small', 'Peak ' + number(peak)), node('small', fmtHMS(latest[0],this.app.tz)));
    this.body.append(plot, axis, node('small', 'Lower line · imbalance from −100% to +100%'));
  }
}

export const MBO_CLASSES = {
  'mbo-queue':QueuePanel, 'mbo-liquidity':LiquidityPanel, 'mbo-large':LargePanel,
  'mbo-strong':StrongPanel, 'mbo-tools':CapabilitiesPanel,
};
export const MBO_DEFS = Object.fromEntries(Object.keys(MBO_CLASSES).map(id =>
  [id, { title:names[id.slice(4)], ic:'list' }]));
