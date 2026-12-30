import { fmtPrice, isNseSymbol, store } from '../../util.js';
import { SessionProfiles, sessionProfileRange } from '../../data/session-profile.js';
import { canonicalQuantity } from '../../data/volume-display.js';
import { tradingDay } from '../../indicators/lib/session.js';
import { group, profileRows, flowRows, updateReloads } from './rows.js';
import { element, field, button, settings, readSettings } from './settings.js';
import { requestMbo, subscribeMbo } from './mbo.js';
import { paint } from './paint.js';

export class Ladder {
  constructor(panel, { profiles = new SessionProfiles(), request = requestMbo, subscribe = panel.sym.hub?.subscribeMbo?.bind(panel.sym.hub) || subscribeMbo } = {}) {
    const { sym, body, box } = panel;
    Object.assign(this, { panel, sym, profiles, request, subscribe, body, canvas: box.c });
    this.s = readSettings();
    this.index = sym.meta.kind === 'INDEX' || sym.meta.volumeAvailable === false;
    this.nse = isNseSymbol(sym.meta) || sym.meta.exchange === 'NSE';
    this.scale = 1 / canonicalQuantity(sym.root, 1);
    this.tools = sym.meta.mbo;
    this.events = new Map();
    this.recent = new Map();
    this.abort = new AbortController();
    this.toolbar = element(panel.el, 'div', null, 'padding:4px 8px;font-size:12px;border-bottom:1px solid var(--border)');
    body.before(this.toolbar);
    const actions = element(this.toolbar, 'div', null, 'display:flex;gap:5px;flex-wrap:wrap');
    this.lockButton = button(actions, 'Lock', () => this.move(this.lock == null ? 0 : null));
    button(actions, 'Centre', () => this.move(null));
    this.options = button(actions, 'Settings', () => this.drawer.hidden ? this.showSettings() : this.hide());
    this.status = element(this.toolbar, 'div', '', 'font-size:11px;color:var(--text-muted);line-height:1.5');
    this.drawer = element(body, 'div', null, 'position:absolute;inset:0;overflow:auto;padding:8px 12px;background:var(--bg-page);font-size:12px;z-index:1');
    this.drawer.hidden = true;
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute('aria-label', 'Price ladder. Arrow keys scroll, Home centres, Enter opens price history.');
    const listen = (target, name, action) => target.addEventListener(name, action, { signal: this.abort.signal, passive: false });
    listen(this.canvas, 'wheel', e => { e.preventDefault(); this.move(-2 * Math.sign(e.deltaY)); });
    listen(this.canvas, 'keydown', e => {
      if (e.key === 'Enter') this.history(this.center);
      else if (e.key === 'Home') this.move(null);
      else if (['ArrowUp', 'ArrowDown'].includes(e.key)) this.move(e.key === 'ArrowUp' ? 1 : -1);
      else return;
      e.preventDefault(); e.stopPropagation();
    });
    listen(this.canvas, 'click', e => {
      const i = Math.floor((e.offsetY - 27) / this.s.height);
      if (i >= 0 && this.top != null) this.history(this.top - i * this.s.step);
    });
    listen(this.drawer, 'keydown', e => { if (e.key === 'Escape') this.hide(); e.stopPropagation(); });
    listen(document, 'visibilitychange', () => this.sync());
    this.observer = new IntersectionObserver(([entry]) => { this.visible = entry.isIntersecting; this.sync(); });
    this.observer.observe(body);
    if (!this.index && !this.tools) {
      request('capabilities', { symbol: sym.root }, this.abort.signal)
        .then(data => this.capabilities(data.tools || {}, data.reason))
        .catch(() => this.capabilities({}, 'Order flow is unavailable.'));
    }
    this.message();
  }

  capabilities(tools, reason) {
    if (this.abort.signal.aborted) return;
    this.tools = tools;
    this.unavailable = reason;
    if (this.editing) settings(this, this.drawer);
    this.sync();
  }

  reason(key) {
    if (key === 'price') return '';
    if (this.index) return 'Index · price only';
    if (key === 'count' && this.nse) return 'NSE provides sizes per price only.';
    if (key !== 'flow' && key !== 'reload') return '';
    const tool = this.tools?.[key === 'flow' ? 'flow' : 'icebergs'];
    if (['exact', 'estimate'].includes(tool?.mode)) return '';
    return tool?.reason || this.unavailable || (this.tools ? 'Unavailable for this symbol.' : 'Checking availability…');
  }

  columns() {
    const keys = this.s.order.filter(k => this.s.columns.includes(k) && !this.reason(k));
    if (this.s.paired && keys.includes('buy') && keys.includes('sell')) {
      keys.splice(Math.min(keys.indexOf('buy'), keys.indexOf('sell')), 1, 'pair');
      keys.splice(keys.findIndex(k => k === 'buy' || k === 'sell'), 1);
    }
    return keys.length ? keys : ['price'];
  }

  message() {
    const messages = [];
    if (this.index) messages.push('Index · price only');
    else {
      if (this.nse) messages.push('Trade side estimate');
      if (this.anchor) messages.push('From ' + new Date(this.anchor).toLocaleTimeString());
      if (this.profileStatus) messages.push(this.profileStatus);
      for (const [key, name, tool] of [['flow', 'Flow', 'flow'], ['reload', 'Reloads', 'icebergs']]) {
        if (key === 'flow' ? !this.s.columns.includes(key) : !this.s.reload) continue;
        messages.push(this.reason(key) || name + ' · ' + (this.nse ? 'estimate' : this.tools[tool].mode));
      }
      if (this.flowStatus) messages.push(this.flowStatus);
    }
    this.status.textContent = messages.join('  ·  ');
  }

  move(amount) {
    this.lock = amount == null || this.center == null ? null : this.center + amount * this.s.step;
    this.lockButton.textContent = this.lock == null ? 'Lock' : 'Unlock';
    this.lockButton.setAttribute('aria-pressed', String(this.lock != null));
    this.panel.schedule();
  }

  showSettings() {
    this.editing = true;
    this.drawer.hidden = false;
    this.options.textContent = 'Done';
    settings(this, this.drawer);
    this.sync();
  }

  hide() {
    this.historyAbort?.abort();
    this.drawer.hidden = true;
    this.editing = false;
    this.options.textContent = 'Settings';
    this.canvas.focus();
    this.sync();
  }

  changed(rebuild = true) {
    store.set('domLadder', this.s);
    if (rebuild) {
      this.recent.clear();
      this.updateProfile();
      settings(this, this.drawer);
    }
    this.sync();
  }

  reanchor() {
    this.anchor = this.anchor ? null : Date.now();
    if (!this.s.columns.includes('volume')) this.s.columns.push('volume');
    this.changed();
    this.hide();
  }

  loadProfile() {
    this.session?.release();
    this.anchored?.release();
    const now = this.sym.lastTs || Date.now();
    const day = tradingDay(now, this.sym.meta);
    if (this.day != null && this.day !== day) this.anchor = null;
    this.day = day;
    const range = sessionProfileRange(now, this.sym.meta);
    this.sessionStart = range.start;
    const spec = { ...range, symbol: this.sym.root, va: 70 };
    const update = () => this.updateProfile();
    this.session = this.profiles.subscribe(spec, update);
    this.anchored = this.anchor ? this.profiles.subscribe({ ...spec, start: this.anchor }, update) : null;
    this.updateProfile();
  }

  updateProfile() {
    if (!this.session) return;
    const session = this.session.snapshot(), active = this.anchored?.snapshot() || session;
    const build = data => data.status === 'ready' ? profileRows(data.rows, this.s.step, this.scale) : null;
    this.full = build(session);
    this.profile = active === session ? this.full : build(active);
    this.profileStatus = this.profile && this.full ? '' :
      [active, session].some(d => ['error', 'stale'].includes(d.status)) ? 'Recorded profile unavailable' : 'Loading profile…';
    this.message();
    this.panel.schedule();
  }

  trades(batch) {
    if (!this.active || this.index || !batch.length) return;
    if (tradingDay(this.sym.lastTs, this.sym.meta) !== this.day) {
      this.anchor = null;
      this.eventAbort?.abort();
      this.pending = null;
      this.recent.clear();
      this.events.clear();
      this.loadProfile();
    }
    if (this.s.columns.includes('recent')) {
      const time = Date.now();
      for (const [, price, size, side] of batch) {
        this.recent.set(group(Math.round(price / this.sym.tick), this.s.step), { size, side, time });
      }
      this.fade();
    }
    this.panel.schedule();
  }

  fade() {
    if (this.timer || !this.active || !this.recent.size) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      for (const [pt, trade] of this.recent) if (Date.now() - trade.time >= 5000) this.recent.delete(pt);
      this.panel.schedule();
      this.fade();
    }, 150);
  }

  sync() {
    if (this.abort.signal.aborted) return;
    const active = this.visible && !document.hidden && this.drawer.hidden;
    if (this.active !== active) {
      this.active = active;
      if (active && !this.index) this.loadProfile();
      else {
        this.session?.release(); this.anchored?.release();
        this.session = this.anchored = null;
        clearTimeout(this.timer); this.timer = null; this.recent.clear();
      }
    }
    const needed = active && (this.columns().includes('flow') || (this.s.reload && !this.reason('reload') && this.columns().includes('price')));
    if (needed && !this.off) this.off = this.subscribe(this.sym.root, msg => this.frame(msg));
    if (!needed && this.off) this.stopFlow();
    this.message();
    if (active) this.panel.schedule();
  }

  stopFlow() {
    this.off?.(); this.off = null;
    this.eventAbort?.abort();
    this.pending = null; this.events.clear(); this.flow = null; this.flowStatus = '';
  }

  frame(msg) {
    if (msg.full) {
      this.eventAbort?.abort();
      this.pending = null; this.events.clear(); this.flow = null;
      this.flowStatus = msg.ready === false ? 'Waiting for order flow…' : '';
      if (msg.tools) this.capabilities(msg.tools, msg.reason);
      if (!this.off || msg.ready === false) {
        this.message();
        this.panel.schedule();
        return;
      }
      if (this.s.reload && !this.reason('reload')) {
        const { signal } = this.eventAbort = new AbortController();
        const pending = this.pending = [];
        this.request('events', { symbol: this.sym.root, kinds: 'iceberg', from: Math.max(msg.lastReset?.t || 0, this.sessionStart) }, signal)
          .then(data => {
            if (signal.aborted) return;
            updateReloads(this.events, data.events || []);
            updateReloads(this.events, pending);
            this.pending = null;
            this.panel.schedule();
          }).catch(() => {
            if (signal.aborted) return;
            this.pending = null; this.flowStatus = 'Reload history unavailable'; this.message();
          });
      }
    }
    if (msg.flow) this.flow = msg.flow;
    if (msg.events) {
      const batch = msg.events.filter(e => e.k === 'iceberg' || e.k === 'reset');
      if (!batch.length && !msg.flow && !msg.full) return;
      if (batch.some(e => e.k === 'reset')) this.flow = null;
      if (this.s.reload) {
        this.pending?.push(...batch);
        updateReloads(this.events, batch);
      }
    }
    this.panel.schedule();
  }

  async history(pt, minutes = 5) {
    if (this.reason('flow') || !Number.isFinite(pt)) return;
    this.editing = false;
    this.drawer.hidden = false;
    this.drawer.replaceChildren();
    this.options.textContent = 'Done';
    this.sync();
    this.historyAbort?.abort();
    const { signal } = this.historyAbort = new AbortController();
    const price = fmtPrice(pt * this.sym.tick, this.sym.meta.decimals);
    element(this.drawer, 'h3', 'Book delta · ' + price + ' · ' + (this.nse ? 'estimate' : this.tools.flow.mode));
    const line = element(this.drawer, 'div', null, 'display:flex;gap:5px;flex-wrap:wrap');
    const input = element(line, 'input', null, field + 'width:94px');
    input.type = 'number'; input.step = this.sym.tick; input.value = price; input.setAttribute('aria-label', 'History price');
    for (const m of [5, 30, 60]) button(line, m + ' min', () => {
      if (input.value && input.reportValidity()) this.history(Math.round(+input.value / this.sym.tick), m);
    });
    const status = element(this.drawer, 'p', 'Loading 10 s intervals…');
    const to = Date.now();
    try {
      const data = await this.request('flow/history', { symbol: this.sym.root, from: to - minutes * 60000, to, res: 10000, lo: pt, hi: pt }, signal);
      if (signal.aborted) return;
      const table = element(this.drawer, 'table', null, 'width:100%;text-align:right;font-variant-numeric:tabular-nums;line-height:1.8');
      const header = table.insertRow();
      for (const title of ['Local time', 'Added', 'Pulled', 'Net']) element(header, 'th', title);
      for (const col of (data.cols || []).slice().reverse()) {
        const v = flowRows(col, 1, null, this.scale).get(pt);
        if (!v) continue;
        const row = table.insertRow();
        for (const value of [new Date(col.t).toLocaleTimeString(), v.added, v.pulled, v.net]) row.insertCell().textContent = value;
      }
      status.textContent = data.reason || (table.rows.length > 1 ? minutes + ' min · 10 s intervals' : 'No recorded flow at this price.');
    } catch {
      if (!signal.aborted) status.textContent = 'Price history unavailable.';
    }
  }

  paint(x, W, H) { if (this.drawer.hidden) paint(this, x, W, H); }

  destroy() {
    this.abort.abort(); this.historyAbort?.abort(); this.stopFlow();
    clearTimeout(this.timer);
    this.profiles.close();
    this.observer.disconnect();
    this.canvas.removeAttribute('tabindex'); this.canvas.removeAttribute('aria-label');
    this.toolbar.remove(); this.drawer.remove();
  }
}
