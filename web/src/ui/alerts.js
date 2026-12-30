// Alerts in the app: AlertCenter (toasts, sound, optional browser notifications, tab hand-off) and the Alerts dock panel.
import { icon } from '../icons.js';
import { hub } from '../data/hub.js';
import { AlertBook, AlertEngine, connectAlertFeed, cleanLevel, CONDITIONS, TONES, MAX_ALERTS } from '../data/alerts.js';
import { AlertSound } from './sound.js';
import { toast, openPopover, sec, item } from './popover.js';
import { escapeHTML, fmtPriceFixed, fmtHM, fmtHMS, fmtDate } from '../util.js';

const svg = body => `<svg class="ic" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const SPEAKER = '<path d="M11 4.7 6.4 8.3H3v7.4h3.4l4.6 3.6z"/>';
const IC = {
  sound: svg(SPEAKER + '<path d="M15.5 8.8a4.6 4.6 0 0 1 0 6.4"/><path d="M18.6 5.8a9 9 0 0 1 0 12.4"/>'),
  muted: svg(SPEAKER + '<path d="m16 9.5 5 5"/><path d="m21 9.5-5 5"/>'),
  pause: svg('<path d="M8.5 5v14"/><path d="M15.5 5v14"/>'),
  play: svg('<path d="M7 4.5v15l12-7.5z"/>'),
};
const SAME_ALERT_MS = 5000; // two tabs reporting one crossing with slightly different ticks

export const symbolName = root => (root === 'NIFTY_SPOT' ? 'Nifty Index' : String(root).replace(/^EQ:/, ''));
const price = (v, d) => fmtPriceFixed(v, d);
const conditionText = a => `${CONDITIONS[a.op]} ${price(a.level, a.decimals)}`;
const crossedText = e => `crossed ${e.dir > 0 ? 'above' : 'below'} ${price(e.level, e.decimals)}`;

export class AlertCenter {
  constructor(app) {
    this.app = app;
    this.book = new AlertBook({ legacyBig: app.state.bigAlerts });
    this.book.on('unsaved', () => toast('Alerts could not be saved in this browser. They last until this tab closes.', 6000));
    window.addEventListener('storage', e => { if (e.key === 'gravity.alerts' || e.key === null) this.book.reload(); });
    this.channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('gravity-alerts') : null;
    this.sound = new AlertSound({ settings: () => this.book.data.sound, wanted: () => this.inUse, channel: this.channel });
    this.engine = new AlertEngine({ items: () => this.book.data.items, onFire: e => this.fire(e) });
    this.shown = new Map(); // alert id -> when its last trigger was shown here
    this.channel?.addEventListener('message', e => { if (e.data?.type === 'trigger') this.show(e.data.event); });
  }
  start() { connectAlertFeed({ hub, engine: this.engine, book: this.book }); }
  get inUse() { return this.book.data.big || this.book.armed.length > 0; }
  meta(root) { return hub.meta(root) || hub.sym(root).meta; }

  fire(event) {
    if (!this.book.record(event)) return;
    this.show(event);
    this.channel?.postMessage({ type: 'trigger', event });
    this.sound.request(event.key, event.dir);
  }
  show(e) {
    const now = Date.now();
    if (now - (this.shown.get(e.id) ?? -Infinity) < SAME_ALERT_MS) return;
    this.shown.set(e.id, now);
    const text = `${symbolName(e.root)} ${crossedText(e)}`;
    toast(`${icon('bell', 13, 1.8)}<span><b>${escapeHTML(symbolName(e.root))}</b> ${escapeHTML(crossedText(e))} ${e.price === e.level ? '' : `<span class="at">at ${price(e.price, e.decimals)}</span>`}${this.sound.state === 'blocked' ? '<span class="at"> · click the page to enable sound</span>' : ''}</span>`, 9000);
    document.querySelector('.toast-wrap .toast:last-child')?.classList.add('toast-alert');
    const live = document.getElementById('alert-live'); if (live) live.textContent = 'Alert: ' + text;
    if (this.book.data.notify && (document.hidden || !document.hasFocus())) this.notify(text, `Last price ${price(e.price, e.decimals)}`, e.key);
  }
  // One tag per trigger: when several tabs notify, the browser shows one.
  notify(title, body, tag) {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const opts = { body, tag, icon: '/assets/gravity-mark.svg', silent: true };
    try { const n = new Notification(title, opts); n.onclick = () => { window.focus(); n.close(); }; }
    catch { navigator.serviceWorker?.ready.then(r => r.showNotification(title, opts)).catch(() => {}); } // Android only allows the worker
  }
  // Ask for permission only from the switch in the panel.
  async setNotify(on) {
    if (on) {
      if (typeof Notification === 'undefined') return;
      const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
      if (permission !== 'granted') { this.book.setNotify(false); return; }
    }
    this.book.setNotify(on);
  }
  setBig(on) { this.book.setBig(on); if (on) this.enableSound(); }
  enableSound() { if (!this.book.data.sound.muted) this.sound.unlock(); }
  bigTrade(root, row) {
    const [ts, px, size, side] = row, decimals = this.meta(root).decimals;
    if (!this.book.data.big) return;
    toast(`<span class="${side > 0 ? 'buy' : 'sell'}">${side > 0 ? 'BUY' : 'SELL'}</span> <b>${Math.round(size)}</b> ${escapeHTML(symbolName(root))} @ ${price(+px, decimals)}`, 5000);
    const event = { key: `big:${root}:${ts}:${side}:${Math.round(size)}`, kind: 'big', root, at: Date.now(), price: +px, dir: side > 0 ? 1 : -1, decimals, size: Math.round(size) };
    this.book.record(event);
    this.sound.request(event.key, event.dir);
  }
  create(input) {
    this.enableSound();
    const a = this.book.add(input);
    if (!a) toast(this.book.data.items.length >= MAX_ALERTS ? `Up to ${MAX_ALERTS} price alerts. Delete one first.` : 'Enter a price above zero.', 3000);
    return a;
  }

  // Price under the pointer on the main pane, on the tick grid; null elsewhere.
  priceAt(ch, y) {
    const pane = ch.paneAt(y);
    if (!pane || pane.kind !== 'main') return null;
    return cleanLevel(Math.round(ch.vAtY(pane, y) / ch.tick) * ch.tick, ch.decimals);
  }
  chartMenu(ch, e) {
    const box = ch.over.getBoundingClientRect(), level = this.priceAt(ch, e.clientY - box.top);
    if (level == null || e.clientY - box.top > ch.plotH) return;
    const root = ch.s.root, decimals = ch.decimals;
    const anchor = document.createElement('span'); anchor.className = 'menu-point';
    anchor.style.left = e.clientX + 'px'; anchor.style.top = e.clientY + 'px';
    document.getElementById('layer').append(anchor);
    const g = n => `<span class="mi-glyph">${icon(n, 15, 1.6)}</span>`;
    const el = openPopover(anchor, (menu, close) => {
      sec(menu, `${escapeHTML(symbolName(root))} · ${price(level, decimals)}`);
      item(menu, { label: 'Alert me when price crosses', ic: g('bell'), onClick: () => { close(); if (this.create({ root, level, decimals })) toast(`Alert set: <b>${escapeHTML(symbolName(root))}</b> crosses ${price(level, decimals)}`, 2500); } });
      item(menu, { label: 'Alert with options…', ic: g('sliders-horizontal'), onClick: () => { close(); this.openForm(ch, level); } });
    }, { onClose: () => anchor.remove() });
    el?.querySelector('.mi')?.focus({ preventScroll: true });
  }
  // The Alerts panel with the form filled for this chart: the crosshair price, else the last price.
  openForm(ch, level = ch.mouse ? this.priceAt(ch, ch.mouse.y) : null) {
    this.app.setActive(ch);
    this.app.openPanel('alerts');
    this.app.dock.get('alerts')?.startNew(level ?? ch.sym.lastPrice);
  }
}

export class AlertsPanel {
  constructor(dock) {
    this.dock = dock; this.app = dock.app; this.center = dock.app.alerts; this.book = this.center.book; this.id = 'alerts';
    this.editing = null;
    this.el = document.createElement('section'); this.el.className = 'panel panel-alerts'; this.el.setAttribute('aria-label', 'Alerts');
    const options = o => Object.entries(o).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
    const toggle = (k, title) => `<button class="al-toggle" data-k="${k}" role="switch" aria-checked="false" aria-describedby="al-${k}-note"><span class="grow"><b>${title}</b><small id="al-${k}-note"></small></span><span class="switch"></span></button>`;
    this.el.innerHTML = `<div class="panel-head"><span class="panel-title">Alerts</span><span class="al-count"></span><span class="sp"></span>
        <button data-act="split" data-tip="Add a panel below" aria-label="Add a panel below">${icon('rows-3', 14, 1.6)}</button>
        <button data-act="close" data-tip="Close panel" aria-label="Close panel">${icon('x', 14, 1.8)}</button></div>
      <div class="panel-sub al-sound" role="group" aria-label="Alert sound">
        <button class="al-btn" data-act="mute"></button>
        <input type="range" min="0" max="100" step="5" aria-label="Alert volume">
        <select class="al-field" aria-label="Alert sound">${options(TONES)}</select>
        <button class="al-text" data-act="preview">Preview</button></div>
      <button class="al-blocked hidden" data-act="unlock">Click to enable sound</button>
      <div class="al-body">
        <form class="al-form" novalidate>
          <div class="al-form-head"><span class="al-form-title"></span><span class="sym-chip"></span></div>
          <div class="al-fields">
            <label><span>Condition</span><select class="al-field" name="op">${options(CONDITIONS)}</select></label>
            <label><span>Price</span><input class="al-field" name="level" type="number" inputmode="decimal" step="any" min="0" autocomplete="off" aria-describedby="al-error"></label>
            <label><span>Trigger</span><select class="al-field" name="repeat"><option value="">Once</option><option value="1">Repeating</option></select></label>
          </div>
          <div class="al-form-foot"><span class="al-error" id="al-error" role="alert"></span><button type="button" class="al-text hidden" data-act="cancel">Cancel</button><button type="submit" class="al-submit"></button></div>
        </form>
        <div class="obj-sec">Price alerts</div><div class="al-list" role="list" aria-label="Price alerts"></div>
        <div class="obj-sec">Also alert me</div>${toggle('big', 'Big trades')}${toggle('notify', 'Browser notifications')}
        <div class="obj-sec">Recent triggers<button class="al-text" data-act="clear">Clear</button></div><div class="al-log" role="list" aria-label="Recent triggers"></div>
        <p class="al-note">Alerts run only while Gravity is open and connected in this browser. A crossing during a disconnect is not reported. Repeating alerts trigger at most once a minute.</p>
      </div>`;
    const $ = s => this.el.querySelector(s);
    this.form = $('.al-form'); this.list = $('.al-list'); this.log = $('.al-log'); this.range = $('input[type=range]'); this.tone = $('.al-sound select');
    this.el.addEventListener('click', e => this.onClick(e));
    this.form.addEventListener('submit', e => { e.preventDefault(); this.submit(); });
    this.form.addEventListener('input', () => this.setError(''));
    this.form.addEventListener('keydown', e => { if (e.key === 'Escape' && this.editing) { e.stopPropagation(); this.stopEdit(); } });
    this.range.addEventListener('input', () => this.paintRange());
    this.range.addEventListener('change', () => this.book.setSound({ volume: this.range.value / 100, muted: false }));
    this.tone.addEventListener('change', () => { this.book.setSound({ tone: this.tone.value }); if (!this.book.data.sound.muted) this.center.sound.preview(); });
    this.offs = [this.book.on('change', () => this.render()), this.center.sound.on('state', () => this.renderSound())];
    this.timer = setInterval(() => this.renderWaiting(), 2000);
  }
  destroy() { clearInterval(this.timer); for (const off of this.offs) off(); this.el.remove(); }
  schedule() { this.render(); }
  setRoot(root) { this.root = root; this.render(); }

  onClick(e) {
    const b = e.target.closest('button'); if (!b) return;
    const { center, book } = this, id = b.closest('[data-id]')?.dataset.id;
    switch (b.dataset.act) {
      case 'close': return this.app.togglePanel('alerts', false);
      case 'split': return this.app.openPanelsMenu(b);
      case 'mute': { const muted = !book.data.sound.muted; book.setSound({ muted }); if (!muted) center.sound.unlock(); return undefined; }
      case 'preview': return center.sound.preview();
      case 'unlock': return center.sound.unlock();
      case 'cancel': return this.stopEdit();
      case 'clear': return book.clearLog();
      case 'edit': return this.startEdit(id);
      case 'toggle': { const on = book.get(id)?.status !== 'on'; if (on) center.enableSound(); return book.setActive(id, on); }
      case 'delete': return this.remove(id);
      default:
    }
    if (b.dataset.k === 'big') center.setBig(!book.data.big);
    if (b.dataset.k === 'notify') center.setNotify(!this.notifyOn).then(() => this.renderToggles());
    return undefined;
  }
  remove(id) {
    const i = this.book.data.items.findIndex(a => a.id === id);
    if (this.editing === id) this.stopEdit(false);
    this.book.remove(id);
    const next = this.book.data.items[Math.min(i, this.book.data.items.length - 1)];
    (next ? this.list.querySelector(`[data-id="${CSS.escape(next.id)}"] [data-act=delete]`) : this.form.level)?.focus();
  }
  startNew(level) {
    this.editing = null; this.form.reset(); this.setError(''); this.renderForm();
    const m = this.center.meta(this.root);
    if (Number.isFinite(level)) this.form.level.value = level.toFixed(m.decimals);
    this.form.level.focus(); this.form.level.select();
  }
  startEdit(id) {
    const a = this.book.get(id); if (!a) return;
    this.editing = id;
    this.form.op.value = a.op; this.form.level.value = a.level.toFixed(a.decimals); this.form.repeat.value = a.repeat ? '1' : '';
    this.setError(''); this.render(); this.form.scrollIntoView({ block: 'nearest' }); this.form.level.focus(); this.form.level.select();
  }
  stopEdit(focus = true) {
    const id = this.editing; this.editing = null; this.form.reset(); this.setError(''); this.render();
    if (focus) this.list.querySelector(`[data-id="${CSS.escape(id || '')}"] [data-act=edit]`)?.focus();
  }
  setError(text) { this.el.querySelector('.al-error').textContent = text; this.form.level.setAttribute('aria-invalid', String(!!text)); }
  submit() {
    const f = this.form, old = this.editing && this.book.get(this.editing);
    const root = old ? old.root : this.root, decimals = old ? old.decimals : this.center.meta(root).decimals;
    const input = { op: f.op.value, level: cleanLevel(f.level.value, decimals), repeat: !!f.repeat.value };
    if (input.level == null) { this.setError('Enter a price above zero.'); f.level.focus(); return; }
    if (old) { this.center.enableSound(); this.book.edit(old.id, input); this.stopEdit(); return; }
    this.editing = null;
    if (this.center.create({ root, decimals, ...input })) { f.level.value = ''; this.renderForm(); f.level.focus(); }
  }

  render() {
    if (!this.root) return;
    if (this.editing && !this.book.get(this.editing)) { this.editing = null; this.form.reset(); }
    // keep keyboard focus on the same button when its row is rebuilt
    const focused = this.list.contains(document.activeElement) ? document.activeElement : null, act = focused?.dataset.act, id = focused?.closest('[data-id]')?.dataset.id;
    this.renderForm(); this.renderSound(); this.renderList(); this.renderToggles(); this.renderLog();
    if (act) this.list.querySelector(`[data-id="${CSS.escape(id)}"] [data-act=${act}]`)?.focus();
  }
  renderForm() {
    const a = this.editing && this.book.get(this.editing), root = a ? a.root : this.root, m = this.center.meta(root), last = hub.sym(root).lastPrice;
    this.el.querySelector('.al-form-title').textContent = a ? 'Edit alert' : 'New price alert';
    this.form.querySelector('.sym-chip').textContent = symbolName(root);
    this.form.level.placeholder = Number.isFinite(last) ? last.toFixed(m.decimals) : '';
    this.form.querySelector('.al-submit').textContent = a ? 'Save' : 'Add alert';
    this.form.querySelector('[data-act=cancel]').classList.toggle('hidden', !a);
  }
  paintRange() { this.range.style.setProperty('--fill', this.range.value + '%'); this.range.setAttribute('aria-valuetext', this.range.value + '%'); }
  renderSound() {
    const s = this.book.data.sound, state = this.center.sound.state, off = state === 'unsupported';
    const mute = this.el.querySelector('[data-act=mute]'), label = s.muted ? 'Unmute alert sounds' : 'Mute alert sounds';
    mute.innerHTML = s.muted ? IC.muted : IC.sound; mute.dataset.tip = label; mute.setAttribute('aria-label', label); mute.classList.toggle('off', s.muted);
    if (document.activeElement !== this.range) this.range.value = Math.round(s.volume * 100);
    this.paintRange(); this.range.classList.toggle('off', s.muted); this.tone.value = s.tone;
    for (const c of [mute, this.range, this.tone, this.el.querySelector('[data-act=preview]')]) c.disabled = off;
    this.el.querySelector('[data-act=preview]').disabled = off || s.muted;
    const note = this.el.querySelector('.al-blocked');
    note.classList.toggle('hidden', !(off || (state === 'blocked' && this.center.inUse)));
    note.disabled = off; note.textContent = off ? 'This browser cannot play alert sounds' : 'Click to enable sound';
  }
  stateText(a) {
    const how = a.repeat ? 'Repeating' : 'Once', times = a.count ? ` · triggered ${a.count}×` : '';
    if (a.status === 'done') return `Triggered ${this.when(a.lastAt)}`;
    if (a.status === 'paused') return `Paused · ${how.toLowerCase()}${times}`;
    return this.center.engine.isLive(a.root) ? how + times : `${how}${times} · waiting for a live price`;
  }
  renderWaiting() { for (const row of this.list.querySelectorAll('[data-id]')) { const a = this.book.get(row.dataset.id), el = row.querySelector('small'); if (a) { const text = this.stateText(a); if (el.textContent !== text) el.textContent = text; } } }
  when(t) { if (t == null) return ''; const tz = this.app.tz; return Date.now() - t < 72000000 ? fmtHM(t, tz) : `${fmtDate(t, tz)}, ${fmtHM(t, tz)}`; }
  renderList() {
    const items = this.book.data.items, armed = this.book.armed.length;
    this.el.querySelector('.al-count').textContent = items.length ? `${armed} active` : '';
    this.list.innerHTML = items.map(a => {
      const name = `${symbolName(a.root)} ${conditionText(a).toLowerCase()}`, on = a.status === 'on', verb = on ? 'Pause' : a.status === 'done' ? 'Set again' : 'Resume';
      const btn = (act, tip, ic, cls = '') => `<button class="obj-btn ${cls}" data-act="${act}" data-tip="${tip}" aria-label="${escapeHTML(`${tip}: ${name}`)}">${ic}</button>`;
      return `<div class="al-row${on ? '' : ' off'}${a.id === this.editing ? ' sel' : ''}" role="listitem" data-id="${escapeHTML(a.id)}">
        <span class="grow"><span class="al-line"><b>${escapeHTML(symbolName(a.root))}</b> ${conditionText(a)}</span><small>${escapeHTML(this.stateText(a))}</small></span>
        ${btn('toggle', verb, on ? IC.pause : a.status === 'done' ? icon('rotate-ccw', 13, 1.8) : IC.play)}${btn('edit', 'Edit', icon('pencil', 13, 1.8))}${btn('delete', 'Delete', icon('trash-2', 13, 1.8), 'del')}</div>`;
    }).join('') || '<div class="al-empty">No price alerts yet. Add one above, or right-click a price on the chart.</div>';
  }
  get notifyOn() { return this.book.data.notify && typeof Notification !== 'undefined' && Notification.permission === 'granted'; }
  renderToggles() {
    const set = (k, on, note, disabled = false) => {
      const b = this.el.querySelector(`[data-k=${k}]`);
      b.setAttribute('aria-checked', on); b.disabled = disabled; b.querySelector('.switch').classList.toggle('on', on); b.querySelector('small').textContent = note;
    };
    const m = this.center.meta(this.root), missing = typeof Notification === 'undefined' || !window.isSecureContext, denied = !missing && Notification.permission === 'denied';
    set('big', this.book.data.big, `Symbols on open charts · ${symbolName(this.root)} from ${this.app.chartBigMin(this.root)} ${m.quantityUnit || 'contracts'}`);
    set('notify', this.notifyOn, missing ? 'Not available in this browser or connection' : denied ? 'Blocked for this site in the browser settings' : 'Price alerts, while Gravity is in the background', missing || denied);
  }
  renderLog() {
    const log = this.book.data.log;
    this.el.querySelector('[data-act=clear]').classList.toggle('hidden', !log.length);
    this.log.innerHTML = log.map(e => `<div class="al-hit ${e.dir > 0 ? 'up' : 'down'}" role="listitem"><time datetime="${new Date(e.at).toISOString()}" title="${escapeHTML(fmtDate(e.at, this.app.tz))}">${fmtHMS(e.at, this.app.tz)}</time><span class="grow"><b>${escapeHTML(symbolName(e.root))}</b> ${e.kind === 'big' ? `big ${e.dir > 0 ? 'buy' : 'sell'} ${e.size}` : crossedText(e)}</span><span class="num">${price(e.price, e.decimals)}</span></div>`).join('') || '<div class="al-empty">Nothing has triggered yet.</div>';
  }
}
