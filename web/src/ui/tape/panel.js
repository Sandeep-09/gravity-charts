import { icon } from '../../icons.js';
import { el, escapeHTML, store } from '../../util.js';
import { AlertSound } from '../sound.js';
import { capabilities, clock, combine, HEIGHT, Prints, summary, visible } from './model.js';

const positive = (v, fallback) => Number.isFinite(+v) && +v >= 1 ? +v : fallback;
const defaults = { mode: 'raw', window: 100, colour: 'side', millis: false, hover: false, sound: false, extras: [] };

export class TapeView {
  constructor(dock, hub) {
    Object.assign(this, { dock, app: dock.app, id: 'tape', hub });
    this.min = positive(store.get('tapeMin', 1), 1);
    this.options = { ...defaults, ...store.get('tapeOptions', {}) };
    if (!Array.isArray(this.options.extras)) this.options.extras = [];
    this.options.window = positive(this.options.window, 100);
    this.streams = new Map();
    this.subscribed = new Set();
    this.offs = [];
    this.snapshot = [];
    this.el = el('section', 'panel panel-tape', `
      <div class="panel-head"><span class="panel-title">Tape</span><span class="sp"></span>
        <button data-act="settings" aria-label="Tape settings" aria-expanded="false">${icon('sliders-horizontal', 15)}</button>
        <button data-act="split" aria-label="Add a panel below">${icon('rows-3', 14)}</button>
        <button data-act="close" aria-label="Close panel">${icon('x', 14)}</button>
      </div>
      <div class="panel-sub">
        <span class="sym-chip" style="overflow:hidden;white-space:nowrap"></span>
        <span class="sp"></span>
        <button class="tabbtn" data-act="pause">Pause</button>
        <label class="meta">min <input type="number" min="1" step="any" aria-label="Minimum size"></label>
      </div>
      <div class="options" hidden style="overflow:auto;flex:none;max-height:45%;background:var(--bg-page)">
        <div class="panel-sub">
          <label>Group <select name="mode"><option value="raw">None</option><option value="time">Time</option><option value="id">Aggressor ID</option></select></label>
          <label> <input name="window" type="number" min="1" aria-label="Time window in milliseconds"> ms</label>
        </div>
        <div class="reason meta" style="padding:5px 12px;color:var(--text-muted)"></div>
        <div class="panel-sub">
          <label>Colour <select name="colour"><option value="side">Side</option><option value="size">Size</option></select></label>
          <label><input name="millis" type="checkbox"> Milliseconds</label>
        </div>
        <div class="panel-sub">
          <label><input name="hover" type="checkbox"> Pause on hover</label>
          <label><input name="sound" type="checkbox"> Big print sound</label>
        </div>
        <div class="symbols" role="group" aria-label="Tape symbols" style="padding:8px 12px;display:flex;gap:10px;flex-wrap:wrap"></div>
      </div>
      <div class="estimate" hidden style="padding:4px 12px;color:var(--amber)"></div>
      <div class="panel-cols"></div>
      <div class="panel-body"><div class="tape-rows" tabindex="0" aria-label="Recent trades">
        <div class="range"><div class="slice"></div></div>
      </div></div>
      <div class="panel-sub tabnum" title="Displayed print counts and trades per second over the last five seconds" style="gap:8px;font-size:11px">
        <span>5s</span><b style="color:var(--up)"></b><b style="color:var(--down)"></b><span class="sp"></span>
        <svg width="43" height="12" aria-hidden="true"><polyline stroke="var(--text-muted)" fill="none"/></svg><span class="rate"></span>
      </div>`);
    this.el.setAttribute('aria-label', 'Tape');
    const get = s => this.el.querySelector(s);
    this.sub = get('.panel-sub');
    this.body = get('.panel-body');
    this.rows = get('.tape-rows');
    this.slice = get('.slice');
    this.range = get('.range');
    this.cols = get('.panel-cols');
    this.pause = get('[data-act=pause]');
    this.settings = get('.options');
    this.floor = get('.meta input');
    this.floor.value = this.min;
    this.floor.onchange = () => {
      this.floor.value = this.min = positive(this.floor.value, 1);
      store.set('tapeMin', this.min);
      this.refresh();
    };
    get('[data-act=close]').onclick = () => this.app.togglePanel(this.id, false);
    get('[data-act=split]').onclick = e => this.app.openPanelsMenu(e.currentTarget);
    get('[data-act=settings]').onclick = e => {
      this.settings.hidden = !this.settings.hidden;
      if (!this.settings.hidden) this.symbols();
      e.currentTarget.setAttribute('aria-expanded', String(!this.settings.hidden));
    };
    this.pause.onclick = () => { this.manual = !this.manual; this.updatePause(); };
    this.rows.onmouseenter = () => { this.over = true; this.updatePause(); };
    this.rows.onmouseleave = () => { this.over = false; this.updatePause(); };
    this.rows.onscroll = () => this.queue();
    this.resize = new ResizeObserver(() => this.queue());
    this.resize.observe(this.rows);

    // Keep the tape independent of the alert centre's exclusive Web Lock.
    this.audio = new AlertSound({ target: this.el, locks: null,
      settings: () => ({ muted: this.options.sound !== true, tone: 'ping', volume: 0.35 }) });
    for (const input of this.settings.querySelectorAll('[name]')) {
      const check = input.type === 'checkbox';
      if (check) {
        input.style.cssText = 'width:auto;height:auto;accent-color:var(--up);vertical-align:middle';
        input.checked = this.options[input.name] === true;
      } else {
        input.style.background = 'var(--chrome-bg)';
        input.value = this.options[input.name];
      }
      input.onchange = () => {
        if (input.name === 'window') input.value = Math.round(positive(input.value, 100));
        this.options[input.name] = check ? input.checked : input.type === 'number' ? +input.value : input.value;
        if (input.name === 'sound' && input.checked) this.audio.unlock();
        store.set('tapeOptions', this.options);
        this.updatePause();
        if (['mode', 'window'].includes(input.name)) this.bind();
        else this.refresh();
      };
    }
    this.offSymbols = hub.on('symbols', () => {
      if (this.root && this.signature() !== this.metaKey) this.bind();
      else if (this.root && !this.settings.hidden) this.symbols();
    });
    this.rt = setInterval(() => { if (!this.paused && this.streams.size) this.updatePace(true); }, 1000);
  }

  setRoot(root) {
    this.root = root;
    this.sym = this.app.replay?.symFor?.(root) || this.hub.sym(root);
    this.manual = false;
    this.updatePause();
    this.bind();
  }

  signature() {
    return JSON.stringify([this.root, ...this.options.extras].map(root => {
      const m = this.hub.symbols.get(root);
      return m && [m.symbol, m.decimals, capabilities(m)];
    }));
  }

  symbols() {
    const box = this.settings.querySelector('.symbols');
    // The hub refreshes metadata periodically. Preserve keyboard focus when
    // prices change but the available choices stay the same.
    const choices = [...this.hub.symbols].map(([root, meta]) => [root, capabilities(meta).trades]);
    const key = JSON.stringify([this.root, choices, !!this.app.replay?.active]);
    if (key === this.choiceKey) return;
    this.choiceKey = key;
    box.replaceChildren('Symbols');
    for (const [root, available] of choices) {
      const label = el('label'), input = el('input');
      input.type = 'checkbox';
      input.style.accentColor = 'var(--up)';
      input.checked = root === this.root || this.options.extras.includes(root);
      input.disabled = this.app.replay?.active || !available || root === this.root || !capabilities(this.sym.meta).trades;
      input.onchange = () => {
        const extras = new Set(this.options.extras);
        if (input.checked) extras.add(root); else extras.delete(root);
        this.options.extras = [...extras];
        store.set('tapeOptions', this.options);
        this.bind();
      };
      label.append(input, root + (available ? '' : ' · price only'));
      box.append(label);
    }
  }

  bind() {
    for (const off of this.offs.splice(0)) off();
    this.metaKey = this.signature();
    if (!this.settings.hidden) this.symbols();
    this.streams.clear();
    const selected = [this.sym];
    const extras = new Set();
    if (!this.app.replay?.active && capabilities(this.sym.meta).trades) {
      for (const root of new Set(this.options.extras)) {
        const meta = this.hub.symbols.get(root);
        if (root === this.root || !meta || !capabilities(meta).trades) continue;
        extras.add(root);
        if (!this.subscribed.has(root)) this.hub.subscribe(root);
        selected.push(this.hub.sym(root));
      }
    }
    for (const root of this.subscribed) if (!extras.has(root)) this.hub.unsubscribe(root);
    this.subscribed = extras;
    const disabled = !capabilities(this.sym.meta).trades;
    const ids = selected.every(s => capabilities(s.meta).ids);
    const mode = this.settings.querySelector('[name=mode]');
    mode.querySelector('[value=id]').disabled = !ids;
    mode.value = !ids && this.options.mode === 'id' ? 'raw' : this.options.mode;
    this.settings.querySelector('.reason').textContent = disabled ? 'Price only · no trade sizes.' :
      !ids ? 'Aggressor IDs unavailable for this selection.' :
      mode.value === 'time' ? 'Consecutive fills at the same price and side.' :
      mode.value === 'id' ? 'Consecutive fills with one ID · volume-weighted price.' : '';
    this.floor.disabled = this.pause.disabled = disabled;
    for (const input of this.settings.querySelectorAll('[name]')) {
      input.disabled = disabled || (input.name === 'window' && mode.value !== 'time');
    }
    if (this.audio.state === 'unsupported') {
      const sound = this.settings.querySelector('[name=sound]');
      sound.disabled = true;
      sound.parentElement.lastChild.textContent = ' Audio unavailable';
    }
    const estimates = selected.filter(s => capabilities(s.meta).estimate).map(s => s.root);
    const note = this.el.querySelector('.estimate');
    note.hidden = !estimates.length;
    note.textContent = estimates.join(', ') + ' · trade side estimate';
    this.sub.querySelector('.sym-chip').textContent = (this.sym.meta.symbol || this.root) +
      (selected.length > 1 ? ' +' + (selected.length - 1) : '');
    if (!disabled) for (const sym of selected) {
      const stream = new Prints(sym.root, mode.value, this.options.window);
      stream.format = new Intl.NumberFormat('en-US', { minimumFractionDigits: sym.meta.decimals, maximumFractionDigits: sym.meta.decimals });
      for (const fill of sym.tape) stream.push(fill);
      this.streams.set(sym.root, stream);
      this.offs.push(sym.on('trades', batch => this.receive(stream, batch)));
      if (this.app.replay?.active) this.offs.push(sym.on('tapeload', () => this.bind()));
    }
    this.rates = [];
    this.refresh();
  }

  receive(stream, batch) {
    const threshold = Math.max(this.min, this.app.chartBigMin(stream.root));
    for (const fill of batch) {
      const change = stream.push(fill);
      if (this.options.sound && !this.paused && change && change.previousSize < threshold && change.row.size >= threshold) {
        this.audio.request(JSON.stringify([stream.root, change.row.t, change.row.agg]), change.row.side);
      }
    }
    if (stream.rows.length > 4000) stream.rows.splice(0, stream.rows.length - 3000);
    if (!this.paused) this.schedule();
  }

  updatePause() {
    this.paused = this.manual || (this.options.hover && this.over);
    this.pause.textContent = this.manual ? 'Resume' : this.paused ? 'Paused' : 'Pause';
    this.pause.setAttribute('aria-pressed', String(!!this.paused));
    if (!this.paused) this.schedule();
  }

  refresh() {
    this.rows.scrollTop = 0;
    this.force = true;
    this.schedule();
  }

  schedule() { this.dirty = true; this.queue(); }
  queue() {
    if (!this.raf) this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      if (this.force || (this.dirty && !this.paused)) this.render();
      else this.paint();
    });
  }

  render() {
    this.dirty = this.force = false;
    this.snapshot = combine(this.streams.values(), this.min);
    const multi = this.streams.size > 1;
    this.grid = (multi ? 'minmax(0,1fr) ' : '') + 'minmax(78px,1.4fr) 50px ' + (this.options.millis ? 82 : 58) + 'px';
    this.cols.style.gridTemplateColumns = this.grid;
    const headings = (multi ? '<span>Symbol</span>' : '') + '<span>Price</span><span style="text-align:right">Size</span><span style="text-align:right">Time</span>';
    if (headings !== this.headings) this.cols.innerHTML = this.headings = headings;
    for (const stream of this.streams.values()) {
      stream.big = this.app.chartBigMin(stream.root);
      stream.max = Math.max(1, ...stream.rows.slice(-200).map(r => r.size));
    }
    this.range.style.height = this.snapshot.length * HEIGHT + 'px';
    this.updatePace();
    this.paint();
  }

  updatePace(sample = false) {
    const { buys, sells, rate } = summary(this.snapshot, Date.now());
    const footer = this.el.lastElementChild;
    footer.style.display = this.streams.size ? '' : 'none';
    const values = [`Buys ${buys}`, `Sells ${sells}`, rate.toFixed(1) + '/s'];
    footer.querySelectorAll('b,.rate').forEach((node, i) => {
      if (node.textContent !== values[i]) node.textContent = values[i];
    });
    if (sample) {
      this.rates.push(rate);
      if (this.rates.length > 30) this.rates.shift();
    }
    const max = Math.max(1, ...this.rates);
    const points = this.rates.map((r, i) => `${i * 42 / 29},${11 - r / max * 10}`).join(' ');
    const line = footer.querySelector('polyline');
    if (line.getAttribute('points') !== points) line.setAttribute('points', points);
  }

  paint() {
    const [start, end] = visible(this.snapshot.length, this.rows.scrollTop, this.rows.clientHeight);
    this.cols.style.paddingRight = (10 + this.rows.offsetWidth - this.rows.clientWidth) + 'px';
    this.slice.style.transform = `translateY(${start * HEIGHT}px)`;
    const html = this.snapshot.slice(start, end).map(row => this.row(row)).join('') ||
      `<div class="empty">${this.floor.disabled ? 'Price only · trade sizes unavailable.' : 'Waiting for matching trades…'}</div>`;
    if (this.sliceHTML !== html) this.slice.innerHTML = this.sliceHTML = html;
  }

  row(row) {
    const stream = this.streams.get(row.root);
    const big = row.size >= stream.big;
    const side = row.side === 1 ? 'buy' : 'sell';
    const size = this.options.colour === 'size';
    const colour = size ? (big ? 'amber' : 'text-muted') : side === 'buy' ? 'up' : 'down';
    const intensity = big ? 25 : 3 + 22 * Math.min(1, row.size / stream.max);
    const symbol = escapeHTML(row.root);
    const time = clock(row.t, this.app.tz, this.options.millis);
    const price = stream.format.format(row.price);
    return `<div class="trow ${big ? 'big' : ''}" title="${symbol} · ${side} · ${row.fills} fill(s)"
      style="grid-template-columns:${this.grid};color:var(--${colour});background:color-mix(in srgb,currentColor ${intensity}%,transparent)">
      ${this.streams.size > 1 ? `<span style="font-size:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${symbol}</span>` : ''}
      <span class="p">${size ? (row.side === 1 ? '↑ ' : '↓ ') : ''}${price}</span>
      <span class="r sz" style="${big ? 'color:inherit' : ''}">${row.size}</span>
      <span class="r">${time}</span></div>`;
  }

  destroy() {
    this.offSymbols();
    for (const off of this.offs.splice(0)) off();
    for (const root of this.subscribed) this.hub.unsubscribe(root);
    this.resize.disconnect();
    clearInterval(this.rt);
    cancelAnimationFrame(this.raf);
    this.audio.ctx?.close();
    this.el.remove();
  }
}
