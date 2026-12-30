// Alerts in the app: AlertCenter (toasts, sound, optional browser notifications, tab hand-off, chart alert lines)
// and the Alerts dock panel (price, indicator, drawing, percent-move, expiry, history, search, bulk actions,
// suggested levels, and local plain-words entry with mandatory confirmation). Webhooks are intentionally omitted.
import { Level3Alerts } from './level3-alerts.js';
import { LEVEL3, LEVEL3_IDS, MAX_SIZE } from '../data/alerts/level3.js';
import { icon } from '../icons.js';
import { hub, API } from '../data/hub.js';
import { loadRegistry, registry, defaultInputsFor } from '../chart/indicators.js';
import { sessionProfileRange } from '../data/session-profile.js';
import {
  AlertBook, AlertEngine, connectAlertFeed, cleanLevel,
  CONDITIONS, PCT_CONDITIONS, ALERT_KINDS, CHECK_MODES, ALERT_TFS, TONES, EXPIRY_PRESETS, MAX_ALERTS,
  DRAWING_LINE_OPS, DRAWING_ZONE_OPS, drawingOpsFor, isAlertableDrawing, isZoneDrawing,
  listAlertableIndicators, indicatorPlotsFor, PRIMARY_PERIOD_INPUT,
  computeSuggestedLevels, parsePlainAlert, filterAlerts, alertSummary,
} from '../data/alerts.js';
import { AlertSound } from './sound.js';
import { AlertChartLines, alertLineSpecs, drawAlertLines, drawAlertAxisTags } from './alerts/lines.js';
import { toast, openPopover, sec, sep, item } from './popover.js';
import { escapeHTML, fmtPriceFixed, fmtHM, fmtHMS, fmtDate, tfLabel } from '../util.js';

const svg = body => `<svg class="ic" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const SPEAKER = '<path d="M11 4.7 6.4 8.3H3v7.4h3.4l4.6 3.6z"/>';
const IC = {
  sound: svg(SPEAKER + '<path d="M15.5 8.8a4.6 4.6 0 0 1 0 6.4"/><path d="M18.6 5.8a9 9 0 0 1 0 12.4"/>'),
  muted: svg(SPEAKER + '<path d="m16 9.5 5 5"/><path d="M21 9.5-5 5"/>'),
  pause: svg('<path d="M8.5 5v14"/><path d="M15.5 5v14"/>'),
  play: svg('<path d="M7 4.5v15l12-7.5z"/>'),
};
const SAME_ALERT_MS = 5000; // two tabs reporting one crossing with slightly different ticks

export const symbolName = root => (root === 'NIFTY_SPOT' ? 'Nifty Index' : String(root).replace(/^EQ:/, ''));
const price = (v, d) => fmtPriceFixed(v, d);
const crossedText = e => {
  if (e.summary) return e.summary;
  if (e.kind === 'big') return `big ${e.dir > 0 ? 'buy' : 'sell'} ${e.size}`;
  if (Number.isFinite(e.level)) return `crossed ${e.dir > 0 ? 'above' : 'below'} ${price(e.level, e.decimals)}`;
  return `triggered (${e.dir > 0 ? 'up' : 'down'})`;
};

function fmtExpiryRemaining(expiresAt, now, tz) {
  if (!Number.isFinite(expiresAt)) return '';
  const diff = expiresAt - now;
  if (diff <= 0) return 'Expired';
  if (diff < 3600000) return `Expires in ${Math.max(1, Math.ceil(diff / 60000))}m`;
  if (diff < 86400000) return `Expires in ${Math.round(diff / 3600000)}h`;
  return `Expires ${fmtDate(expiresAt, tz)} ${fmtHM(expiresAt, tz)}`;
}

function toDatetimeLocal(ms) {
  const d = new Date(ms);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export class AlertCenter {
  constructor(app, opts = {}) {
    this.app = app;
    this.book = new AlertBook({ storage: opts.storage, legacyBig: app.state.bigAlerts });
    this.book.on('unsaved', () => toast('Alerts could not be saved in this browser. They last until this tab closes.', 6000));
    window.addEventListener('storage', e => { if (e.key === 'gravity.alerts' || e.key === null) this.book.reload(); });
    this.channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('gravity-alerts') : null;
    this.sound = new AlertSound({ settings: () => this.book.data.sound, wanted: () => this.inUse, channel: this.channel });
    this.engine = new AlertEngine({
      items: () => this.book.data.items,
      onFire: e => this.fire(e),
      registry: () => registry(),
      chartResultFor: (root, tf, op) => this.chartResultFor(root, tf, op),
    });
    this.lines = new AlertChartLines({ app, book: this.book, registry: () => registry() });
    this.level3 = new Level3Alerts({
      source: () => app.mboSource, settings: () => this.book.data.level3, now: () => Date.now() + (app.clockSkew || 0),
      roots: () => (app.charts || []).map(c => c.s?.root).filter(Boolean),
      isIndex: root => root === 'NIFTY_SPOT' || this.meta(root)?.kind === 'INDEX',
      report: (root, a) => this.level3Alert(root, a), note: () => this.app.dock?.get('alerts')?.renderToggles?.(),
    });
    this.shown = new Map(); // alert id -> when its last trigger was shown here
    this.profileCache = new Map(); // root -> { ts, profile, status }
    this.channel?.addEventListener('message', e => { if (e.data?.type === 'trigger') this.show(e.data.event); });
  }

  start() {
    this.book.expireDue();
    this.level3.sync();
    this.offLevel3 = this.book.on('change', () => this.level3.sync());
    this.offFeed = connectAlertFeed({ hub, engine: this.engine, book: this.book });
    this.lines.start();
    this.expiryTimer = setInterval(() => this.book.expireDue(), 5000);
    if (typeof this.app.on === 'function') {
      this.offDrawings = this.app.on('drawings', ch => this.syncDrawings(ch));
    }
    // If saved armed alerts include any indicator alerts, load the indicator registry in the background.
    if (this.book.armed.some(a => a.kind === 'indicator')) this.ensureRegistry();
  }

  destroy() {
    clearInterval(this.expiryTimer);
    this.offFeed?.();
    this.offLevel3?.(); this.level3.close();
    this.offDrawings?.();
    this.lines.destroy();
  }

  ensureRegistry() {
    if (this._regLoading || Object.keys(registry()).length) return Promise.resolve(registry());
    this._regLoading = loadRegistry().then(() => {
      this._regLoading = null;
      this.app.dock?.get('alerts')?.schedule();
      this.lines.schedule();
      return registry();
    }).catch(() => { this._regLoading = null; return registry(); });
    return this._regLoading;
  }

  get inUse() { return this.book.data.big || this.book.data.level3.on || !!this.app.paper || this.book.armed.length > 0; }
  meta(root) { return hub.meta(root) || hub.sym(root).meta; }

  activeChartFor(root) {
    if (this.app.active?.s?.root === root) return this.app.active;
    return (this.app.charts || []).find(c => c.s?.root === root) || null;
  }

  chartResultFor(root, tf, operand) {
    if (!operand || operand.source !== 'indicator') return null;
    const ch = (this.app.charts || []).find(c => c.s?.root === root && c.s?.tf === tf);
    if (!ch?.inds?.list) return null;
    if (operand.indUid) {
      const byUid = ch.inds.list.find(x => x.uid === operand.indUid && x.id === operand.indId && x.result);
      if (byUid) return byUid.result;
    }
    const want = JSON.stringify(operand.inputs || {});
    const match = ch.inds.list.find(x => x.id === operand.indId && x.result && JSON.stringify(x.inputs || {}) === want);
    return match?.result || null;
  }

  chartDrawings(root) {
    const ch = this.activeChartFor(root);
    if (!ch?.drawings?.items) return [];
    return ch.drawings.items.filter(isAlertableDrawing);
  }

  syncDrawings(ch) {
    if (!ch?.drawings?.items) return;
    const root = ch.s?.root;
    if (!root) return;
    for (const d of ch.drawings.items) {
      if (isAlertableDrawing(d)) this.book.updateDrawingGeometry(d.id, root, d);
    }
    this.lines.schedule();
    this.app.dock?.get('alerts')?.schedule();
  }

  // Authoritative session profile for suggested levels (reuses open chart's SessionProfileLayer or fetches once).
  sessionProfileFor(root) {
    const ch = this.activeChartFor(root);
    if (ch?.sessionProfile?.profile && ch.sessionProfile.status !== 'off') return ch.sessionProfile.profile;
    const m = this.meta(root);
    if (!m || m.kind === 'INDEX' || m.volumeAvailable === false || root === 'NIFTY_SPOT') return null;
    const cached = this.profileCache.get(root);
    const now = Date.now();
    if (cached && now - cached.ts < 30000) return cached.profile;
    if (cached?.loading) return { status: 'loading' };
    const range = sessionProfileRange(now, m, false);
    const rec = { ts: now, loading: true, profile: { status: 'loading' } };
    this.profileCache.set(root, rec);
    API('profile', { symbol: m.symbol || root, from: range.start, to: Math.min(now, range.end), va: 0.7 })
      .then(data => {
        rec.loading = false; rec.ts = Date.now();
        rec.profile = { ...data, status: 'ready' };
        this.app.dock?.get('alerts')?.schedule();
      })
      .catch(() => {
        rec.loading = false; rec.ts = Date.now();
        rec.profile = { status: 'error' };
        this.app.dock?.get('alerts')?.schedule();
      });
    return rec.profile;
  }

  suggestedLevels(root) {
    const ch = this.activeChartFor(root);
    const m = this.meta(root) || {};
    const bars = ch?.bars || [];
    const tf = ch?.s?.tf || 300;
    const sessionProfile = this.sessionProfileFor(root);
    return computeSuggestedLevels({ root, meta: m, bars, tf, sessionProfile });
  }

  // Entry points for native Chart rendering (listed in Integration lines for chart.js).
  drawLines(ch, ctx, pane) {
    this.lines.markNative();
    if (this.book.data.showLines === false) return;
    const specs = alertLineSpecs(ch, this.book.data.items, { showLines: true, now: this.book.now(), registry: registry() });
    drawAlertLines(ch, ctx, pane, specs);
  }
  drawAxisTags(ch, ctx) {
    this.lines.markNative();
    if (this.book.data.showLines === false) return;
    const specs = alertLineSpecs(ch, this.book.data.items, { showLines: true, now: this.book.now(), registry: registry() });
    drawAlertAxisTags(ch, ctx, specs);
  }

  fire(event) {
    if (!this.book.record(event)) return;
    this.show(event);
    this.channel?.postMessage({ type: 'trigger', event });
    this.sound.request(event.key, event.dir, event.tone ?? null);
  }

  show(e) {
    const now = Date.now();
    const dedupeId = e.alertId || e.id || e.key;
    if (now - (this.shown.get(dedupeId) ?? -Infinity) < SAME_ALERT_MS) return;
    this.shown.set(dedupeId, now);
    const detail = crossedText(e);
    const text = `${symbolName(e.root)} ${detail}`;
    const atPrice = e.price != null && e.price !== e.level ? ` <span class="at">at ${price(e.price, e.decimals)}</span>` : '';
    const closeBadge = e.check === 'close' && !/close\b/i.test(detail) ? '<span class="at"> · bar close</span>' : '';
    const blocked = this.sound.state === 'blocked' && e.tone !== 'silent' ? '<span class="at"> · click the page to enable sound</span>' : '';
    toast(`${icon('bell', 13, 1.8)}<span><b>${escapeHTML(symbolName(e.root))}</b> ${escapeHTML(detail)}${atPrice}${closeBadge}${blocked}</span>`, 9000);
    document.querySelector('.toast-wrap .toast:last-child')?.classList.add('toast-alert');
    const live = document.getElementById('alert-live'); if (live) live.textContent = 'Alert: ' + text;
    if (this.book.data.notify && (document.hidden || !document.hasFocus())) this.notify(text, `Last price ${price(e.price, e.decimals)}`, e.key);
  }

  // One tag per trigger: when several tabs notify, the browser shows one.
  notify(title, body, tag) {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const opts = { body, tag, icon: '/assets/gravity-mark.svg', silent: true };
    try { const n = new Notification(title, opts); n.onclick = () => { window.focus(); n.close(); }; }
    catch { navigator.serviceWorker?.ready.then(r => r.showNotification(title, opts)).catch(() => {}); }
  }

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

  setLevel3(patch) { this.book.setLevel3(patch); if (patch.on) this.enableSound(); }
  level3Alert(root, a) {
    const m = this.meta(root);
    this.fire({ key: `level3:${root}:${a.key}`, kind: 'level3', root, at: Date.now(), price: a.pt * (m.tick || 1), dir: a.dir, decimals: m.decimals, size: a.size, summary: a.text });
  }

  create(input) {
    if (input?.tone !== 'silent') this.enableSound();
    if (input?.kind === 'indicator') this.ensureRegistry();
    const a = this.book.add(input);
    if (!a) {
      const msg = this.book.data.items.length >= MAX_ALERTS
        ? `Up to ${MAX_ALERTS} alerts. Delete one first.`
        : input?.expiresAt != null && input.expiresAt <= this.book.now()
          ? 'Expiry must be in the future.'
          : 'Check alert settings and enter a valid value.';
      toast(msg, 3000);
    }
    return a;
  }

  // Price under the pointer on the main pane, on the tick grid; null elsewhere.
  priceAt(ch, y) {
    const pane = ch.paneAt(y);
    if (!pane || pane.kind !== 'main') return null;
    return cleanLevel(Math.round(ch.vAtY(pane, y) / ch.tick) * ch.tick, ch.decimals);
  }

  chartMenu(ch, e) {
    const box = ch.over.getBoundingClientRect();
    const x = e.clientX - box.left, y = e.clientY - box.top;
    const level = this.priceAt(ch, y);
    if (level == null || y > ch.plotH) return;
    const root = ch.s.root, decimals = ch.decimals, tf = ch.s.tf;
    const hit = ch.drawings?.hit ? ch.drawings.hit({ x, y }) : null;
    const hitDrawing = hit?.item && isAlertableDrawing(hit.item) ? hit.item : null;

    const anchor = document.createElement('span'); anchor.className = 'menu-point';
    anchor.style.left = e.clientX + 'px'; anchor.style.top = e.clientY + 'px';
    document.getElementById('layer').append(anchor);
    const g = n => `<span class="mi-glyph">${icon(n, 15, 1.6)}</span>`;
    const el = openPopover(anchor, (menu, close) => {
      sec(menu, `${escapeHTML(symbolName(root))} · ${price(level, decimals)}`);
      item(menu, {
        label: 'Alert when price crosses',
        ic: g('bell'),
        onClick: () => {
          close();
          if (this.create({ kind: 'price', root, level, decimals, check: 'touch' })) {
            toast(`Alert set: <b>${escapeHTML(symbolName(root))}</b> crosses ${price(level, decimals)}`, 2500);
          }
        },
      });
      item(menu, {
        label: `Alert on ${tfLabel(tf)} bar close`,
        ic: g('clock'),
        onClick: () => {
          close();
          if (this.create({ kind: 'price', root, level, decimals, check: 'close', tf })) {
            toast(`Bar-close alert set: <b>${escapeHTML(symbolName(root))}</b> crosses ${price(level, decimals)} (${tfLabel(tf)} close)`, 2500);
          }
        },
      });
      if (hitDrawing) {
        sep(menu);
        item(menu, {
          label: `Alert on ${escapeHTML(hitDrawing.name || hitDrawing.type)}…`,
          ic: g('trending-up'),
          onClick: () => { close(); this.openForm(ch, level, { kind: 'drawing', drawing: hitDrawing }); },
        });
      }
      sep(menu);
      item(menu, {
        label: 'Alert with options…',
        ic: g('sliders-horizontal'),
        onClick: () => { close(); this.openForm(ch, level); },
      });
    }, { onClose: () => anchor.remove() });
    el?.querySelector('.mi')?.focus({ preventScroll: true });
  }

  openForm(ch, level = ch?.mouse ? this.priceAt(ch, ch.mouse.y) : null, extra = {}) {
    if (ch) this.app.setActive(ch);
    this.app.openPanel('alerts');
    this.app.dock.get('alerts')?.startNew(level ?? ch?.sym?.lastPrice, extra);
  }
}

export class AlertsPanel {
  constructor(dock) {
    this.dock = dock; this.app = dock.app; this.center = dock.app.alerts; this.book = this.center.book; this.id = 'alerts';
    this.editing = null;
    this.viewTab = 'alerts'; // 'alerts' | 'history'
    this.kind = 'price';     // 'price' | 'indicator' | 'drawing' | 'pct'
    this.search = '';
    this.statusFilter = 'all'; // 'all' | 'on' | 'paused' | 'done'
    this.onlyCurrentSymbol = false;
    this.histSearch = '';
    this.histKind = 'all';
    this.selected = new Set();
    this.confirmDeleteAll = false;
    this.nlDraft = null;
    this.nlError = '';

    // Form state preserved cleanly across re-renders
    this.draft = {
      op: 'cross', level: '', pct: '1.0', bars: '5',
      tf: 300, check: 'touch', repeat: false, expiryPreset: 'never', expiryCustom: '',
      showLine: true, tone: '', note: '', sourceLabel: '',
      // indicator fields
      indLhsMode: 'indicator', indId: 'rsi', indPlot: 'rsi', indPeriod: '14',
      indRhsMode: 'value', indValue: '70', indRhsId: 'ema', indRhsPlot: 'ema', indRhsPeriod: '21',
      // drawing fields
      drawingId: '', drawingExtend: true, drawingFib: '0.618',
    };

    this.el = document.createElement('section');
    this.el.className = 'panel panel-alerts';
    this.el.setAttribute('aria-label', 'Alerts');
    const options = o => Object.entries(o).map(([k, v]) => `<option value="${k}">${escapeHTML(v)}</option>`).join('');
    const toggle = (k, title) => `<button class="al-toggle" data-k="${k}" role="switch" aria-checked="false" aria-describedby="al-${k}-note"><span class="grow"><b>${title}</b><small id="al-${k}-note"></small></span><span class="switch"></span></button>`;

    this.el.innerHTML = `<div class="panel-head"><span class="panel-title">Alerts</span><span class="al-count"></span><span class="sp"></span>
        <button data-act="toggle-lines" data-tip="Show or hide alert lines on chart" aria-label="Show or hide alert lines" aria-pressed="true"></button>
        <button data-act="split" data-tip="Add a panel below" aria-label="Add a panel below">${icon('rows-3', 14, 1.6)}</button>
        <button data-act="close" data-tip="Close panel" aria-label="Close panel">${icon('x', 14, 1.8)}</button></div>
      <div class="panel-sub al-sound" role="group" aria-label="Alert sound">
        <button class="al-btn" data-act="mute"></button>
        <input type="range" min="0" max="100" step="5" aria-label="Alert volume">
        <select class="al-field" aria-label="Alert sound">${options(TONES)}</select>
        <button class="al-text" data-act="preview">Preview</button></div>
      <button class="al-blocked hidden" data-act="unlock">Click to enable sound</button>
      <div class="al-view-tabs" role="tablist" aria-label="Alert views">
        <button role="tab" data-view="alerts" aria-selected="true" class="active">Alerts <span class="al-tab-cnt" data-cnt="alerts"></span></button>
        <button role="tab" data-view="history" aria-selected="false">History <span class="al-tab-cnt" data-cnt="history"></span></button>
      </div>
      <div class="al-body">
        <div class="al-view" data-panel="alerts">
          <div class="al-nl">
            <div class="al-nl-row">
              <input type="text" class="al-field al-nl-input" placeholder='Type e.g. "NQ crosses above 30000"' aria-label="Plain-words alert entry" autocomplete="off">
              <button type="button" class="al-nl-btn" data-act="nl-parse">Parse</button>
            </div>
            <div class="al-nl-error" role="alert"></div>
            <div class="al-confirm hidden" role="region" aria-label="Confirm parsed alert"></div>
          </div>

          <form class="al-form" novalidate>
            <div class="al-form-head">
              <span class="al-form-title"></span>
              <span class="sym-chip"></span>
            </div>
            <div class="al-kind-tabs" role="tablist" aria-label="Alert type">
              ${Object.entries(ALERT_KINDS).map(([k, label]) => `<button type="button" role="tab" data-kind="${k}" aria-selected="${k === 'price'}">${escapeHTML(label)}</button>`).join('')}
            </div>
            <div class="al-suggested hidden" aria-label="Suggested levels"></div>
            <div class="al-kind-fields"></div>
            <div class="al-common-fields">
              <label><span>Check</span>
                <select class="al-field" name="check">${options(CHECK_MODES)}</select>
              </label>
              <label class="al-tf-wrap"><span>Interval</span>
                <select class="al-field" name="tf">${ALERT_TFS.map(t => `<option value="${t}">${tfLabel(t)}</option>`).join('')}</select>
              </label>
              <label><span>Trigger</span>
                <select class="al-field" name="repeat"><option value="">Once</option><option value="1">Repeating</option></select>
              </label>
              <label><span>Expiry</span>
                <select class="al-field" name="expiryPreset">${EXPIRY_PRESETS.map(p => `<option value="${p.id}">${escapeHTML(p.label)}</option>`).join('')}</select>
              </label>
              <label class="al-expiry-custom hidden"><span>Expires at</span>
                <input class="al-field" name="expiryCustom" type="datetime-local">
              </label>
              <label><span>Sound</span>
                <select class="al-field" name="tone">
                  <option value="">Default sound</option>
                  <option value="silent">Silent (visual only)</option>
                  ${options(TONES)}
                </select>
              </label>
              <label class="al-note-field"><span>Note (optional)</span>
                <input class="al-field" name="note" type="text" maxlength="160" placeholder="Reason or plan" autocomplete="off">
              </label>
            </div>
            <div class="al-form-foot">
              <label class="al-checkline al-checkline-inline">
                <input type="checkbox" name="showLine" checked>
                <span>Alert line</span>
              </label>
              <span class="al-error" id="al-error" role="alert"></span>
              <button type="button" class="al-text hidden" data-act="cancel">Cancel</button>
              <button type="submit" class="al-submit"></button>
            </div>
          </form>

          <div class="obj-sec al-list-head">
            <span>Saved alerts</span>
            <span class="al-head-acts">
              <button type="button" class="al-text" data-act="pause-all"></button>
            </span>
          </div>
          <div class="al-toolbar">
            <div class="al-search-wrap">
              ${icon('search', 13, 1.8)}
              <input type="search" class="al-field al-search" placeholder="Search alerts…" aria-label="Search alerts">
            </div>
            <div class="al-filters" role="group" aria-label="Filter alerts">
              <button type="button" class="al-chip active" data-filter="all">All</button>
              <button type="button" class="al-chip" data-filter="on">Active</button>
              <button type="button" class="al-chip" data-filter="paused">Paused</button>
              <button type="button" class="al-chip" data-filter="done">Done</button>
              <button type="button" class="al-chip" data-act="sym-only" aria-pressed="false" title="Show only alerts for the active symbol">This symbol</button>
            </div>
          </div>
          <div class="al-bulk hidden" role="toolbar" aria-label="Bulk alert actions"></div>
          <div class="al-list" role="list" aria-label="Alerts"></div>

          <div class="obj-sec">Also alert me</div>
          ${toggle('big', 'Big trades')}
          ${toggle('level3', 'Level 3 order flow')}
          <div class="al-l3 hidden" role="group" aria-label="Level 3 alert types"></div>
          ${toggle('notify', 'Browser notifications')}
          <p class="al-note">Alerts run locally while Gravity is open and connected in this browser. Closed-bar alerts fire once after a bar finalizes and never from a forming bar. A crossing during a disconnect is not reported.</p>
        </div>

        <div class="al-view hidden" data-panel="history">
          <div class="al-toolbar">
            <div class="al-search-wrap">
              ${icon('search', 13, 1.8)}
              <input type="search" class="al-field al-hist-search" placeholder="Search history…" aria-label="Search alert history">
            </div>
            <div class="al-filters" role="group" aria-label="Filter history">
              <button type="button" class="al-chip active" data-hfilter="all">All</button>
              <button type="button" class="al-chip" data-hfilter="alerts">Alerts</button>
              <button type="button" class="al-chip" data-hfilter="big">Big trades</button>
              <button type="button" class="al-chip" data-hfilter="level3">Level 3</button>
              <span class="sp"></span>
              <button type="button" class="al-text" data-act="clear">Clear</button>
            </div>
          </div>
          <div class="al-log" role="list" aria-label="Alert history"></div>
        </div>
      </div>`;

    const $ = s => this.el.querySelector(s);
    this.form = $('.al-form');
    this.kindFields = $('.al-kind-fields');
    this.suggestedEl = $('.al-suggested');
    this.list = $('.al-list');
    this.bulkEl = $('.al-bulk');
    this.log = $('.al-log');
    this.range = $('.al-sound input[type=range]');
    this.tone = $('.al-sound select');
    this.nlInput = $('.al-nl-input');
    this.nlErrorEl = $('.al-nl-error');
    this.confirmEl = $('.al-confirm');
    this.searchInput = $('.al-search');
    this.histSearchInput = $('.al-hist-search');

    this.el.addEventListener('click', e => this.onClick(e));
    this.el.addEventListener('change', e => this.onChange(e));
    this.form.addEventListener('submit', e => { e.preventDefault(); this.submit(); });
    this.form.addEventListener('input', e => this.onFormInput(e));
    this.form.addEventListener('keydown', e => { if (e.key === 'Escape' && this.editing) { e.stopPropagation(); this.stopEdit(); } });

    this.nlInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); this.parsePlainWords(); }
      else if (e.key === 'Escape') { e.stopPropagation(); this.clearPlainWords(); }
    });
    this.nlInput.addEventListener('input', () => {
      if (this.nlError) { this.nlError = ''; this.renderPlainWords(); }
    });

    this.searchInput.addEventListener('input', () => {
      this.search = this.searchInput.value;
      this.confirmDeleteAll = false;
      this.renderList();
    });
    this.histSearchInput.addEventListener('input', () => {
      this.histSearch = this.histSearchInput.value;
      this.renderLog();
    });

    this.range.addEventListener('input', () => this.paintRange());
    this.range.addEventListener('change', () => this.book.setSound({ volume: this.range.value / 100, muted: false }));
    this.tone.addEventListener('change', () => { this.book.setSound({ tone: this.tone.value }); if (!this.book.data.sound.muted) this.center.sound.preview(); });

    this.offs = [this.book.on('change', () => this.render()), this.center.sound.on('state', () => this.renderSound())];
    this.timer = setInterval(() => this.renderWaiting(), 2000);
  }

  destroy() { clearInterval(this.timer); for (const off of this.offs) off(); this.el.remove(); }
  schedule() { this.render(); }
  setRoot(root) {
    this.root = root;
    const ch = this.center.activeChartFor(root);
    if (ch?.s?.tf && !this.editing) this.draft.tf = ch.s.tf;
    this.render();
  }

  currentRoot() {
    const ed = this.editing && this.book.get(this.editing);
    return ed ? ed.root : (this.root || this.app.active?.s?.root || 'NQ');
  }

  onFormInput(e) {
    this.setError('');
    const el = e.target;
    if (!el?.name) return;
    if (el.type === 'checkbox') this.draft[el.name] = el.checked;
    else this.draft[el.name] = el.value;
    if (el.name === 'level') this.draft.sourceLabel = '';
  }

  onChange(e) {
    const el = e.target;
    if (el.dataset.l3) {
      const id = el.dataset.l3, now = this.book.data.level3[id], min = Math.round(+el.value);
      if (el.type === 'number' && !(min >= 1 && min <= MAX_SIZE)) { el.value = now.min; return; }
      this.center.setLevel3({ [id]: { ...now, ...(el.type === 'checkbox' ? { on: el.checked } : { min }) } });
      return;
    }
    if (el.matches('[data-sel-id]')) {
      const id = el.dataset.selId;
      if (el.checked) this.selected.add(id); else this.selected.delete(id);
      this.confirmDeleteAll = false;
      this.renderBulk();
      return;
    }
    if (el.matches('[data-sel-all]')) {
      const visible = this.visibleItems();
      if (el.checked) for (const a of visible) this.selected.add(a.id);
      else for (const a of visible) this.selected.delete(a.id);
      this.confirmDeleteAll = false;
      this.renderList();
      return;
    }
    if (!this.form.contains(el) || !el.name) return;
    const name = el.name;
    if (el.type === 'checkbox') this.draft[name] = el.checked;
    else if (name === 'repeat') this.draft.repeat = !!el.value;
    else if (name === 'tf') this.draft.tf = Number(el.value) || 300;
    else this.draft[name] = el.value;

    if (name === 'indId') {
      const reg = registry();
      const plots = indicatorPlotsFor(this.draft.indId, reg);
      this.draft.indPlot = plots[0]?.id || this.draft.indId;
      const pk = PRIMARY_PERIOD_INPUT[this.draft.indId];
      const defs = pk ? defaultInputsFor(this.draft.indId) : {};
      this.draft.indPeriod = pk && defs[pk] != null ? String(defs[pk]) : '';
      this.renderKindFields();
    } else if (name === 'indRhsId') {
      const reg = registry();
      const plots = indicatorPlotsFor(this.draft.indRhsId, reg);
      this.draft.indRhsPlot = plots[0]?.id || this.draft.indRhsId;
      const pk = PRIMARY_PERIOD_INPUT[this.draft.indRhsId];
      const defs = pk ? defaultInputsFor(this.draft.indRhsId) : {};
      this.draft.indRhsPeriod = pk && defs[pk] != null ? String(defs[pk]) : '';
      this.renderKindFields();
    } else if (name === 'indLhsMode' || name === 'indRhsMode' || name === 'drawingId') {
      if (this.draft.indLhsMode === 'price' && registry()[this.draft.indRhsId]?.position !== 'overlay') {
        this.draft.indRhsId = 'ema';
        this.draft.indRhsPlot = 'ema';
        this.draft.indRhsPeriod = '20';
      }
      this.renderKindFields();
    } else if (name === 'check' || name === 'expiryPreset') {
      this.syncCommonVisibility();
    }
  }

  onClick(e) {
    const share = e.target.closest('[data-share-alert]');
    if (share) {
      const text = share.dataset.shareAlert;
      const send = navigator.share ? navigator.share({ text }) : navigator.clipboard?.writeText(text);
      if (!send) return toast('Sharing and clipboard access are unavailable.');
      send.then(() => { if (!navigator.share) toast('Alert copied for chat.'); })
        .catch(err => { if (err.name !== 'AbortError') toast('Could not share this alert.'); });
      return;
    }
    const hitRow = e.target.closest('.al-hit[data-t]');
    if (hitRow && !e.target.closest('button')) {
      const t = Number(hitRow.dataset.t), r = hitRow.dataset.root;
      if (Number.isFinite(t) && r === this.app.active?.s?.root) this.app.focusTime?.(t);
      return;
    }

    const b = e.target.closest('button'); if (!b) return;
    const { center, book } = this;
    const id = b.closest('[data-id]')?.dataset.id;

    if (b.dataset.view) {
      this.viewTab = b.dataset.view;
      this.renderTabs();
      return;
    }
    if (b.dataset.kind) {
      this.setKind(b.dataset.kind);
      return;
    }
    if (b.dataset.filter) {
      this.statusFilter = b.dataset.filter;
      this.confirmDeleteAll = false;
      this.renderList();
      return;
    }
    if (b.dataset.hfilter) {
      this.histKind = b.dataset.hfilter;
      this.renderLog();
      return;
    }
    if (b.dataset.sugPrice) {
      this.applySuggestedLevel(Number(b.dataset.sugPrice), b.dataset.sugLabel || '');
      return;
    }

    switch (b.dataset.act) {
      case 'close': return this.app.togglePanel('alerts', false);
      case 'split': return this.app.openPanelsMenu(b);
      case 'toggle-lines': return book.setShowLines(book.data.showLines === false);
      case 'mute': { const muted = !book.data.sound.muted; book.setSound({ muted }); if (!muted) center.sound.unlock(); return undefined; }
      case 'preview': return center.sound.preview();
      case 'unlock': return center.sound.unlock();
      case 'cancel': return this.stopEdit();
      case 'clear': return book.clearLog();
      case 'nl-parse': return this.parsePlainWords();
      case 'nl-confirm': return this.confirmPlainWords();
      case 'nl-edit': return this.editPlainWordsInForm();
      case 'nl-cancel': return this.clearPlainWords();
      case 'sym-only': { this.onlyCurrentSymbol = !this.onlyCurrentSymbol; this.confirmDeleteAll = false; this.renderList(); return undefined; }
      case 'pause-all': {
        const hasArmed = book.armed.length > 0;
        if (hasArmed) {
          const n = book.pauseAll();
          if (n) toast(`Paused ${n} active ${n === 1 ? 'alert' : 'alerts'}`, 2200);
        } else {
          const n = book.resumeAll();
          if (n) { center.enableSound(); toast(`Resumed ${n} paused ${n === 1 ? 'alert' : 'alerts'}`, 2200); }
        }
        return undefined;
      }
      case 'bulk-pause': { const n = book.pauseAll([...this.selected]); this.selected.clear(); if (n) toast(`Paused ${n} alerts`, 2200); return undefined; }
      case 'bulk-resume': { const n = book.resumeAll([...this.selected]); this.selected.clear(); if (n) { center.enableSound(); toast(`Resumed ${n} alerts`, 2200); } return undefined; }
      case 'bulk-hide-lines': { book.setLinesVisible([...this.selected], false); return undefined; }
      case 'bulk-show-lines': { book.setLinesVisible([...this.selected], true); return undefined; }
      case 'bulk-delete': {
        const ids = [...this.selected];
        if (this.editing && this.selected.has(this.editing)) this.stopEdit(false);
        const n = book.removeMany(ids);
        this.selected.clear();
        if (n) toast(`Deleted ${n} ${n === 1 ? 'alert' : 'alerts'}`, 2500);
        return undefined;
      }
      case 'clear-done': {
        const n = book.removeByStatus(['done', 'expired']);
        if (n) toast(`Removed ${n} finished/expired ${n === 1 ? 'alert' : 'alerts'}`, 2500);
        return undefined;
      }
      case 'delete-all': {
        if (!this.confirmDeleteAll) { this.confirmDeleteAll = true; this.renderBulk(); return undefined; }
        this.confirmDeleteAll = false;
        const ids = this.visibleItems().map(a => a.id);
        if (this.editing && ids.includes(this.editing)) this.stopEdit(false);
        const n = book.removeMany(ids);
        this.selected.clear();
        if (n) toast(`Deleted ${n} ${n === 1 ? 'alert' : 'alerts'}`, 2500);
        return undefined;
      }
      case 'delete-all-cancel': { this.confirmDeleteAll = false; this.renderBulk(); return undefined; }
      case 'line': { const a = book.get(id); if (a) book.setLineVisible(id, a.showLine === false); return undefined; }
      case 'edit': return this.startEdit(id);
      case 'toggle': { const on = book.get(id)?.status !== 'on'; if (on) center.enableSound(); return book.setActive(id, on); }
      case 'delete': return this.remove(id);
      default:
    }
    if (b.dataset.k === 'level3') center.setLevel3({ on: !book.data.level3.on });
    if (b.dataset.k === 'big') center.setBig(!book.data.big);
    if (b.dataset.k === 'notify') center.setNotify(!this.notifyOn).then(() => this.renderToggles());
    return undefined;
  }

  // ---------------------------------------------------------------- plain-words entry (always shown back for confirmation)
  parsePlainWords() {
    const raw = this.nlInput.value;
    const root = this.currentRoot();
    const ch = this.center.activeChartFor(root);
    const knownSymbols = [...hub.symbols.values()];
    const res = parsePlainAlert(raw, {
      defaultRoot: root,
      defaultTf: ch?.s?.tf || 300,
      decimalsFor: r => this.center.meta(r)?.decimals ?? 2,
      knownSymbols,
      suggestedLevels: this.center.suggestedLevels(root),
      now: () => this.book.now(),
    });
    if (!res.ok) {
      this.nlDraft = null;
      this.nlError = res.error;
      this.renderPlainWords();
      this.nlInput.focus();
      return;
    }
    if (res.draft.kind === 'indicator') this.center.ensureRegistry();
    this.nlError = '';
    this.nlDraft = res;
    this.renderPlainWords();
    this.confirmEl.querySelector('[data-act=nl-confirm]')?.focus();
  }

  confirmPlainWords() {
    if (!this.nlDraft?.draft) return;
    const created = this.center.create(this.nlDraft.draft);
    if (created) {
      toast(`Alert added: <b>${escapeHTML(symbolName(created.root))}</b> ${escapeHTML(alertSummary(created, registry()))}`, 3000);
      this.nlInput.value = '';
      this.clearPlainWords();
    }
  }

  editPlainWordsInForm() {
    if (!this.nlDraft?.draft) return;
    const d = this.nlDraft.draft;
    this.editing = null;
    this.loadDraftIntoForm(d);
    this.clearPlainWords();
    this.renderForm();
    this.form.scrollIntoView({ block: 'nearest' });
  }

  clearPlainWords() {
    this.nlDraft = null;
    this.nlError = '';
    this.renderPlainWords();
  }

  renderPlainWords() {
    this.nlErrorEl.textContent = this.nlError;
    this.nlInput.setAttribute('aria-invalid', String(!!this.nlError));
    if (!this.nlDraft) {
      this.confirmEl.classList.add('hidden');
      this.confirmEl.innerHTML = '';
      return;
    }
    const d = this.nlDraft.draft;
    const tags = [
      ALERT_KINDS[d.kind] || d.kind,
      symbolName(d.root),
      d.check === 'close' ? `${tfLabel(d.tf || 300)} bar close` : 'On touch',
      d.repeat ? 'Repeating' : 'Once',
      d.showLine === false ? 'Line hidden' : 'Line shown',
      d.expiresAt ? fmtExpiryRemaining(d.expiresAt, this.book.now(), this.app.tz) : 'No expiry',
    ];
    this.confirmEl.classList.remove('hidden');
    this.confirmEl.innerHTML = `
      <div class="al-confirm-head">Confirm parsed alert</div>
      <div class="al-confirm-sum">${escapeHTML(this.nlDraft.summary)}</div>
      <div class="al-confirm-tags">${tags.map(t => `<span class="al-badge">${escapeHTML(t)}</span>`).join('')}</div>
      <div class="al-confirm-acts">
        <button type="button" class="al-text" data-act="nl-cancel">Cancel</button>
        <button type="button" class="al-text" data-act="nl-edit">Edit in form</button>
        <button type="button" class="al-submit" data-act="nl-confirm">Confirm &amp; add</button>
      </div>`;
  }

  // ---------------------------------------------------------------- suggested levels
  applySuggestedLevel(lvl, label) {
    if (!Number.isFinite(lvl) || lvl <= 0) return;
    const root = this.currentRoot();
    const dec = this.center.meta(root)?.decimals ?? 2;
    const last = hub.sym(root).lastPrice;
    this.kind = 'price';
    this.draft.level = lvl.toFixed(dec);
    this.draft.sourceLabel = label;
    if (Number.isFinite(last)) {
      this.draft.op = lvl > last ? 'above' : lvl < last ? 'below' : 'cross';
    } else {
      this.draft.op = 'cross';
    }
    this.setError('');
    this.renderForm();
    const inp = this.form.querySelector('[name=level]');
    inp?.focus(); inp?.select();
  }

  renderSuggested() {
    if (this.kind !== 'price') {
      this.suggestedEl.classList.add('hidden');
      this.suggestedEl.innerHTML = '';
      return;
    }
    const root = this.currentRoot();
    const dec = this.center.meta(root)?.decimals ?? 2;
    const levels = this.center.suggestedLevels(root);
    const unavailableNotes = [...new Set(levels.filter(l => !l.available && l.reason).map(l => l.reason))];
    this.suggestedEl.classList.remove('hidden');
    this.suggestedEl.innerHTML = `<div class="al-sug-head">Suggested levels</div>
      <div class="al-sug-grid">${levels.map(l => {
        if (l.available) {
          return `<button type="button" class="al-sug-chip" data-sug-price="${l.price}" data-sug-label="${escapeHTML(l.label)}" data-tip="${escapeHTML(`Use ${l.label} (${price(l.price, dec)})`)}" aria-label="${escapeHTML(`Use ${l.label} at ${price(l.price, dec)}`)}">
            <b>${escapeHTML(l.shortLabel)}</b><span class="num">${price(l.price, dec)}</span>
          </button>`;
        }
        return `<button type="button" class="al-sug-chip off" disabled title="${escapeHTML(l.reason || 'Unavailable')}" aria-label="${escapeHTML(`${l.label}: ${l.reason || 'Unavailable'}`)}">
          <b>${escapeHTML(l.shortLabel)}</b><span>—</span>
        </button>`;
      }).join('')}</div>
      ${unavailableNotes.length ? `<div class="al-sug-note">${escapeHTML(unavailableNotes[0])}</div>` : ''}`;
  }

  // ---------------------------------------------------------------- form & kinds
  setKind(kind) {
    if (!Object.hasOwn(ALERT_KINDS, kind)) return;
    this.kind = kind;
    if (kind === 'indicator') {
      this.center.ensureRegistry();
      if (!Object.hasOwn(CONDITIONS, this.draft.op)) this.draft.op = 'cross';
    } else if (kind === 'price' || kind === 'pct') {
      if (!Object.hasOwn(CONDITIONS, this.draft.op)) this.draft.op = 'cross';
    } else if (kind === 'drawing') {
      const drws = this.center.chartDrawings(this.currentRoot());
      const cur = drws.find(d => String(d.id) === String(this.draft.drawingId)) || drws[0];
      if (cur) {
        this.draft.drawingId = String(cur.id);
        const ops = drawingOpsFor(cur);
        if (!Object.hasOwn(ops, this.draft.op)) this.draft.op = isZoneDrawing(cur) ? 'enter' : 'cross';
      }
    }
    this.setError('');
    this.renderForm();
  }

  loadDraftIntoForm(a) {
    this.kind = a.kind || 'price';
    this.draft.op = a.op || 'cross';
    this.draft.check = a.check || 'touch';
    this.draft.tf = a.tf || this.center.activeChartFor(a.root || this.root)?.s?.tf || 300;
    this.draft.repeat = !!a.repeat;
    this.draft.showLine = a.showLine !== false;
    this.draft.tone = a.tone || '';
    this.draft.note = a.note || '';
    this.draft.sourceLabel = a.sourceLabel || '';
    if (a.expiresAt) {
      this.draft.expiryPreset = 'custom';
      this.draft.expiryCustom = toDatetimeLocal(a.expiresAt);
    } else {
      this.draft.expiryPreset = 'never';
      this.draft.expiryCustom = '';
    }
    if (this.kind === 'price') {
      this.draft.level = Number.isFinite(a.level) ? a.level.toFixed(a.decimals ?? 2) : '';
    } else if (this.kind === 'pct') {
      this.draft.pct = String(a.pct ?? '1.0');
      this.draft.bars = String(a.bars ?? '5');
    } else if (this.kind === 'indicator') {
      this.center.ensureRegistry();
      if (a.lhs?.source === 'price') {
        this.draft.indLhsMode = 'price';
        if (a.rhs?.source === 'indicator') {
          this.draft.indRhsMode = 'indicator';
          this.draft.indRhsId = a.rhs.indId;
          this.draft.indRhsPlot = a.rhs.plotId;
          const pk = PRIMARY_PERIOD_INPUT[a.rhs.indId];
          this.draft.indRhsPeriod = pk && a.rhs.inputs?.[pk] != null ? String(a.rhs.inputs[pk]) : '';
        }
      } else if (a.lhs?.source === 'indicator') {
        this.draft.indLhsMode = 'indicator';
        this.draft.indId = a.lhs.indId;
        this.draft.indPlot = a.lhs.plotId;
        const pk = PRIMARY_PERIOD_INPUT[a.lhs.indId];
        this.draft.indPeriod = pk && a.lhs.inputs?.[pk] != null ? String(a.lhs.inputs[pk]) : '';
        if (a.rhs?.source === 'value') {
          this.draft.indRhsMode = 'value';
          this.draft.indValue = String(a.rhs.value);
        } else if (a.rhs?.source === 'indicator') {
          this.draft.indRhsMode = 'indicator';
          this.draft.indRhsId = a.rhs.indId;
          this.draft.indRhsPlot = a.rhs.plotId;
          const rpk = PRIMARY_PERIOD_INPUT[a.rhs.indId];
          this.draft.indRhsPeriod = rpk && a.rhs.inputs?.[rpk] != null ? String(a.rhs.inputs[rpk]) : '';
        }
      }
    } else if (this.kind === 'drawing' && a.drawing) {
      this.draft.drawingId = a.drawing.id != null ? String(a.drawing.id) : '';
      this.draft.drawingExtend = a.drawing.extend !== false;
      if (Number.isFinite(a.drawing.levelRatio)) this.draft.drawingFib = String(a.drawing.levelRatio);
    }
  }

  startNew(level, extra = {}) {
    this.viewTab = 'alerts';
    this.editing = null;
    this.setError('');
    const m = this.center.meta(this.root);
    this.draft.sourceLabel = '';
    this.draft.note = '';
    this.draft.expiryPreset = 'never';
    this.draft.expiryCustom = '';
    this.draft.showLine = true;
    if (extra.kind === 'drawing' && extra.drawing) {
      this.kind = 'drawing';
      this.draft.drawingId = String(extra.drawing.id);
      this.draft.op = isZoneDrawing(extra.drawing) ? 'enter' : 'cross';
      this.render();
      this.form.scrollIntoView({ block: 'nearest' });
      return;
    }
    this.kind = extra.kind || 'price';
    if (Number.isFinite(level)) this.draft.level = level.toFixed(m.decimals);
    this.render();
    const inp = this.form.querySelector('[name=level]');
    inp?.focus(); inp?.select();
  }

  startEdit(id) {
    const a = this.book.get(id); if (!a) return;
    this.viewTab = 'alerts';
    this.editing = id;
    this.loadDraftIntoForm(a);
    this.setError('');
    this.render();
    this.form.scrollIntoView({ block: 'nearest' });
    this.form.querySelector('input:not([type=checkbox]), select')?.focus();
  }

  stopEdit(focus = true) {
    const id = this.editing; this.editing = null;
    this.draft.level = ''; this.draft.note = ''; this.draft.sourceLabel = '';
    this.draft.expiryPreset = 'never'; this.draft.expiryCustom = '';
    this.setError(''); this.render();
    if (focus) this.list.querySelector(`[data-id="${CSS.escape(id || '')}"] [data-act=edit]`)?.focus();
  }

  setError(text) {
    this.el.querySelector('.al-error').textContent = text;
    this.form.querySelector('[name=level]')?.setAttribute('aria-invalid', String(!!text));
  }

  resolveExpiry() {
    const preset = this.draft.expiryPreset || 'never';
    if (preset === 'never') return { ok: true, value: null };
    const now = this.book.now();
    if (preset === 'custom') {
      const ms = Date.parse(this.draft.expiryCustom);
      if (!Number.isFinite(ms) || ms <= now) return { ok: false, error: 'Choose an expiry time in the future.' };
      return { ok: true, value: ms };
    }
    const found = EXPIRY_PRESETS.find(p => p.id === preset);
    if (!found || !(found.ms > 0)) return { ok: true, value: null };
    return { ok: true, value: now + found.ms };
  }

  submit() {
    const old = this.editing && this.book.get(this.editing);
    const root = old ? old.root : this.currentRoot();
    const decimals = old ? old.decimals : (this.center.meta(root)?.decimals ?? 2);
    const exp = this.resolveExpiry();
    if (!exp.ok) { this.setError(exp.error); return; }

    const common = {
      root, decimals,
      check: this.draft.check === 'close' ? 'close' : 'touch',
      repeat: !!this.draft.repeat,
      expiresAt: exp.value,
      showLine: this.draft.showLine !== false,
      tone: this.draft.tone || null,
      note: (this.draft.note || '').trim(),
      sourceLabel: (this.draft.sourceLabel || '').trim(),
    };

    let payload = null;
    if (this.kind === 'price') {
      const level = cleanLevel(this.draft.level, decimals);
      if (level == null) { this.setError('Enter a price above zero.'); this.form.querySelector('[name=level]')?.focus(); return; }
      payload = { ...common, kind: 'price', op: this.draft.op, level, tf: common.check === 'close' ? (Number(this.draft.tf) || 300) : null };
    } else if (this.kind === 'pct') {
      const pct = Number(this.draft.pct), bars = Number(this.draft.bars);
      if (!Number.isFinite(pct) || pct <= 0 || pct > 1000) { this.setError('Enter a percent move above zero (up to 1000%).'); return; }
      if (!Number.isInteger(bars) || bars < 1 || bars > 500) { this.setError('Enter a bar count between 1 and 500.'); return; }
      payload = { ...common, kind: 'pct', op: this.draft.op, pct, bars, tf: Number(this.draft.tf) || 300 };
    } else if (this.kind === 'indicator') {
      const reg = registry();
      const buildInd = (indId, plotId, periodStr) => {
        const inputs = {};
        const pk = PRIMARY_PERIOD_INPUT[indId];
        if (pk && periodStr !== '' && Number.isFinite(Number(periodStr)) && Number(periodStr) > 0) inputs[pk] = Number(periodStr);
        return { source: 'indicator', indId, plotId: plotId || indicatorPlotsFor(indId, reg)[0]?.id || indId, inputs };
      };
      let lhs, rhs;
      if (this.draft.indLhsMode === 'price') {
        lhs = { source: 'price' };
        rhs = buildInd(this.draft.indRhsId, this.draft.indRhsPlot, this.draft.indRhsPeriod);
      } else {
        lhs = buildInd(this.draft.indId, this.draft.indPlot, this.draft.indPeriod);
        if (this.draft.indRhsMode === 'indicator') {
          rhs = buildInd(this.draft.indRhsId, this.draft.indRhsPlot, this.draft.indRhsPeriod);
        } else {
          const val = Number(this.draft.indValue);
          if (!Number.isFinite(val)) { this.setError('Enter a valid target number.'); return; }
          rhs = { source: 'value', value: val };
        }
      }
      payload = { ...common, kind: 'indicator', op: this.draft.op, lhs, rhs, tf: Number(this.draft.tf) || 300 };
    } else if (this.kind === 'drawing') {
      const drws = this.center.chartDrawings(root);
      let drw = drws.find(d => String(d.id) === String(this.draft.drawingId));
      if (!drw && old?.kind === 'drawing' && old.drawing) drw = old.drawing;
      if (!drw) { this.setError('Select a drawing on the chart first.'); return; }
      const ref = {
        id: drw.id, type: drw.type, ...(drw.baseId ? { baseId: drw.baseId } : {}),
        name: drw.name || drw.type, pts: drw.pts,
        extend: this.draft.drawingExtend !== false,
        extendLeft: drw.extendLeft === true, extendRight: drw.extendRight === true,
        ...(drw.type === 'fibRetracement' ? { levelRatio: Number(this.draft.drawingFib) || 0.618 } : {}),
      };
      payload = { ...common, kind: 'drawing', op: this.draft.op, drawing: ref, tf: common.check === 'close' ? (Number(this.draft.tf) || 300) : null };
    }

    if (old) {
      if (payload.tone !== 'silent') this.center.enableSound();
      this.book.edit(old.id, payload);
      this.stopEdit();
      return;
    }
    this.editing = null;
    if (this.center.create(payload)) {
      this.draft.level = ''; this.draft.note = ''; this.draft.sourceLabel = '';
      this.renderForm();
    }
  }

  remove(id) {
    const visible = this.visibleItems();
    const i = visible.findIndex(a => a.id === id);
    if (this.editing === id) this.stopEdit(false);
    this.selected.delete(id);
    this.book.remove(id);
    const next = this.visibleItems()[Math.min(i, Math.max(0, this.visibleItems().length - 1))];
    (next ? this.list.querySelector(`[data-id="${CSS.escape(next.id)}"] [data-act=delete]`) : this.form.querySelector('input, select'))?.focus();
  }

  visibleItems() {
    return filterAlerts(this.book.data.items, {
      query: this.search,
      status: this.statusFilter,
      root: this.onlyCurrentSymbol ? this.currentRoot() : null,
    }, registry());
  }

  // ---------------------------------------------------------------- rendering
  render() {
    if (!this.root) return;
    if (this.editing && !this.book.get(this.editing)) this.editing = null;
    // Prune deleted ids from selection
    const validIds = new Set(this.book.data.items.map(a => a.id));
    for (const id of [...this.selected]) if (!validIds.has(id)) this.selected.delete(id);

    const focused = this.list.contains(document.activeElement) ? document.activeElement : null;
    const act = focused?.dataset.act, fid = focused?.closest('[data-id]')?.dataset.id;
    const formFocused = this.form.contains(document.activeElement) ? document.activeElement : null;
    const formName = formFocused?.name || null;
    const selStart = formFocused && typeof formFocused.selectionStart === 'number' ? formFocused.selectionStart : null;
    const selEnd = formFocused && typeof formFocused.selectionEnd === 'number' ? formFocused.selectionEnd : null;

    this.renderHeader();
    this.renderTabs();
    this.renderSound();
    this.renderPlainWords();
    this.renderForm();
    this.renderList();
    this.renderToggles();
    this.renderLog();

    if (act && fid) this.list.querySelector(`[data-id="${CSS.escape(fid)}"] [data-act=${act}]`)?.focus();
    else if (formName) {
      const next = this.form.querySelector(`[name="${CSS.escape(formName)}"]`);
      if (next && next !== document.activeElement) {
        next.focus({ preventScroll: true });
        if (selStart != null && typeof next.setSelectionRange === 'function') {
          try { next.setSelectionRange(selStart, selEnd ?? selStart); } catch { /* number inputs reject setSelectionRange */ }
        }
      }
    }
  }

  renderHeader() {
    const items = this.book.data.items, armed = this.book.armed.length;
    this.el.querySelector('.al-count').textContent = items.length ? `${armed} active` : '';
    const lineBtn = this.el.querySelector('[data-act=toggle-lines]');
    const shown = this.book.data.showLines !== false;
    lineBtn.innerHTML = icon(shown ? 'eye' : 'eye-off', 14, 1.7);
    lineBtn.setAttribute('aria-pressed', String(shown));
    lineBtn.dataset.tip = shown ? 'Hide all alert lines on chart' : 'Show alert lines on chart';
    lineBtn.classList.toggle('off', !shown);
  }

  renderTabs() {
    const items = this.book.data.items.length, logs = this.book.data.log.length;
    this.el.querySelector('[data-cnt=alerts]').textContent = items ? `(${items})` : '';
    this.el.querySelector('[data-cnt=history]').textContent = logs ? `(${logs})` : '';
    for (const b of this.el.querySelectorAll('.al-view-tabs [data-view]')) {
      const on = b.dataset.view === this.viewTab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    }
    for (const p of this.el.querySelectorAll('.al-view[data-panel]')) {
      p.classList.toggle('hidden', p.dataset.panel !== this.viewTab);
    }
  }

  renderForm() {
    const old = this.editing && this.book.get(this.editing);
    const root = old ? old.root : this.currentRoot();
    this.el.querySelector('.al-form-title').textContent = old ? 'Edit alert' : 'New alert';
    this.form.querySelector('.sym-chip').textContent = symbolName(root);
    this.form.querySelector('.al-submit').textContent = old ? 'Save alert' : 'Add alert';
    this.form.querySelector('[data-act=cancel]').classList.toggle('hidden', !old);

    for (const b of this.form.querySelectorAll('.al-kind-tabs [data-kind]')) {
      const on = b.dataset.kind === this.kind;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
      b.disabled = Boolean(old && !on); // keep alert kind fixed while editing an existing alert
    }

    this.renderSuggested();
    this.renderKindFields();

    // Sync common controls
    const f = this.form;
    f.elements.check.value = this.draft.check;
    f.elements.tf.value = String(this.draft.tf || 300);
    f.elements.repeat.value = this.draft.repeat ? '1' : '';
    f.elements.expiryPreset.value = this.draft.expiryPreset || 'never';
    f.elements.expiryCustom.value = this.draft.expiryCustom || '';
    f.elements.tone.value = this.draft.tone || '';
    if (document.activeElement !== f.elements.note) f.elements.note.value = this.draft.note || '';
    f.elements.showLine.checked = this.draft.showLine !== false;
    this.syncCommonVisibility();
  }

  syncCommonVisibility() {
    const needsTf = this.kind === 'indicator' || this.kind === 'pct' || this.draft.check === 'close';
    this.form.querySelector('.al-tf-wrap').classList.toggle('hidden', !needsTf);
    const isCustom = this.draft.expiryPreset === 'custom';
    this.form.querySelector('.al-expiry-custom').classList.toggle('hidden', !isCustom);
    if (isCustom && !this.draft.expiryCustom) {
      this.draft.expiryCustom = toDatetimeLocal(this.book.now() + 3600000);
      this.form.elements.expiryCustom.value = this.draft.expiryCustom;
    }
  }

  renderKindFields() {
    const root = this.currentRoot(), m = this.center.meta(root) || {};
    const last = hub.sym(root).lastPrice;
    const optsHtml = (obj, sel) => Object.entries(obj).map(([k, v]) => `<option value="${escapeHTML(k)}"${k === sel ? ' selected' : ''}>${escapeHTML(v)}</option>`).join('');

    if (this.kind === 'price') {
      const ph = Number.isFinite(last) ? last.toFixed(m.decimals ?? 2) : '';
      this.kindFields.innerHTML = `<div class="al-fields al-fields-2">
        <label><span>Condition</span><select class="al-field" name="op">${optsHtml(CONDITIONS, this.draft.op)}</select></label>
        <label><span>Price${this.draft.sourceLabel ? ` (${escapeHTML(this.draft.sourceLabel)})` : ''}</span>
          <input class="al-field" name="level" type="number" inputmode="decimal" step="any" min="0" placeholder="${escapeHTML(ph)}" value="${escapeHTML(this.draft.level)}" autocomplete="off" aria-describedby="al-error">
        </label>
      </div>`;
      return;
    }

    if (this.kind === 'pct') {
      this.kindFields.innerHTML = `<div class="al-fields al-fields-3">
        <label><span>Direction</span><select class="al-field" name="op">${optsHtml(PCT_CONDITIONS, this.draft.op)}</select></label>
        <label><span>Move %</span><input class="al-field" name="pct" type="number" inputmode="decimal" step="0.1" min="0.01" max="1000" value="${escapeHTML(this.draft.pct)}"></label>
        <label><span>Over bars</span><input class="al-field" name="bars" type="number" inputmode="numeric" step="1" min="1" max="500" value="${escapeHTML(this.draft.bars)}"></label>
      </div>`;
      return;
    }

    if (this.kind === 'indicator') {
      const reg = registry();
      const catalog = listAlertableIndicators(reg, m);
      if (!catalog.length) {
        this.kindFields.innerHTML = '<div class="al-empty-box">Loading indicator library…</div>';
        this.center.ensureRegistry();
        return;
      }
      const indOpts = (selId, onlyOverlay = false) => catalog
        .filter(x => !onlyOverlay || x.position === 'overlay')
        .map(x => `<option value="${escapeHTML(x.id)}"${x.id === selId ? ' selected' : ''}${x.disabled ? ' disabled' : ''}>${escapeHTML(x.title)}${x.disabled ? ' (no volume)' : ''}</option>`)
        .join('');

      const lhsIsPrice = this.draft.indLhsMode === 'price';
      const lhsPlots = indicatorPlotsFor(this.draft.indId, reg);
      const lhsPk = PRIMARY_PERIOD_INPUT[this.draft.indId];
      const rhsIsInd = lhsIsPrice || this.draft.indRhsMode === 'indicator';
      const rhsPlots = indicatorPlotsFor(this.draft.indRhsId, reg);
      const rhsPk = PRIMARY_PERIOD_INPUT[this.draft.indRhsId];

      this.kindFields.innerHTML = `<div class="al-ind-grid">
        <div class="al-fields al-fields-2">
          <label><span>Compare</span>
            <select class="al-field" name="indLhsMode">
              <option value="indicator"${!lhsIsPrice ? ' selected' : ''}>Indicator</option>
              <option value="price"${lhsIsPrice ? ' selected' : ''}>Price vs overlay</option>
            </select>
          </label>
          <label><span>Condition</span>
            <select class="al-field" name="op">${optsHtml(CONDITIONS, this.draft.op)}</select>
          </label>
        </div>
        ${!lhsIsPrice ? `<div class="al-fields ${lhsPk ? 'al-fields-3' : 'al-fields-2'}">
          <label><span>Indicator</span><select class="al-field" name="indId">${indOpts(this.draft.indId)}</select></label>
          ${lhsPlots.length > 1 ? `<label><span>Plot</span><select class="al-field" name="indPlot">${lhsPlots.map(p => `<option value="${escapeHTML(p.id)}"${p.id === this.draft.indPlot ? ' selected' : ''}>${escapeHTML(p.title)}</option>`).join('')}</select></label>` : ''}
          ${lhsPk ? `<label><span>Period</span><input class="al-field" name="indPeriod" type="number" min="1" max="500" step="1" value="${escapeHTML(this.draft.indPeriod)}"></label>` : ''}
        </div>` : ''}
        <div class="al-fields ${rhsIsInd ? (rhsPk ? 'al-fields-3' : 'al-fields-2') : 'al-fields-2'}">
          ${!lhsIsPrice ? `<label><span>Target</span>
            <select class="al-field" name="indRhsMode">
              <option value="value"${!rhsIsInd ? ' selected' : ''}>Fixed value</option>
              <option value="indicator"${rhsIsInd ? ' selected' : ''}>Indicator plot</option>
            </select>
          </label>` : ''}
          ${!rhsIsInd ? `<label><span>Value</span><input class="al-field" name="indValue" type="number" step="any" value="${escapeHTML(this.draft.indValue)}"></label>` : `
            <label><span>${lhsIsPrice ? 'Overlay indicator' : 'Target indicator'}</span><select class="al-field" name="indRhsId">${indOpts(this.draft.indRhsId, lhsIsPrice)}</select></label>
            ${rhsPlots.length > 1 ? `<label><span>Target plot</span><select class="al-field" name="indRhsPlot">${rhsPlots.map(p => `<option value="${escapeHTML(p.id)}"${p.id === this.draft.indRhsPlot ? ' selected' : ''}>${escapeHTML(p.title)}</option>`).join('')}</select></label>` : ''}
            ${rhsPk ? `<label><span>Period</span><input class="al-field" name="indRhsPeriod" type="number" min="1" max="500" step="1" value="${escapeHTML(this.draft.indRhsPeriod)}"></label>` : ''}
          `}
        </div>
      </div>`;
      return;
    }

    if (this.kind === 'drawing') {
      const drws = this.center.chartDrawings(root);
      const old = this.editing && this.book.get(this.editing);
      if (!drws.length && !(old?.kind === 'drawing')) {
        this.kindFields.innerHTML = `<div class="al-empty-box">No alertable drawings on ${escapeHTML(symbolName(root))}. Draw a Trend Line, Horizontal Line, Ray, Channel, Rectangle or Fib Retracement on the chart first.</div>`;
        return;
      }
      const list = drws.length ? drws : [old.drawing];
      const cur = list.find(d => String(d.id) === String(this.draft.drawingId)) || list[0];
      this.draft.drawingId = String(cur.id);
      const ops = drawingOpsFor(cur);
      if (!Object.hasOwn(ops, this.draft.op)) this.draft.op = isZoneDrawing(cur) ? 'enter' : 'cross';
      const isFib = cur.type === 'fibRetracement';
      this.kindFields.innerHTML = `<div class="al-ind-grid">
        <div class="al-fields al-fields-2">
          <label><span>Drawing</span>
            <select class="al-field" name="drawingId">
              ${list.map(d => `<option value="${escapeHTML(String(d.id))}"${String(d.id) === String(cur.id) ? ' selected' : ''}>${escapeHTML(d.name || d.type)}</option>`).join('')}
            </select>
          </label>
          <label><span>Condition</span>
            <select class="al-field" name="op">${optsHtml(ops, this.draft.op)}</select>
          </label>
        </div>
        ${isFib ? `<div class="al-fields al-fields-2">
          <label><span>Fib level</span>
            <select class="al-field" name="drawingFib">
              ${[['0', '0%'], ['0.236', '23.6%'], ['0.382', '38.2%'], ['0.5', '50%'], ['0.618', '61.8%'], ['0.786', '78.6%'], ['1', '100%']].map(([v, lbl]) => `<option value="${v}"${this.draft.drawingFib === v ? ' selected' : ''}>${lbl}</option>`).join('')}
            </select>
          </label>
        </div>` : ''}
        <label class="al-checkline">
          <input type="checkbox" name="drawingExtend"${this.draft.drawingExtend !== false ? ' checked' : ''}>
          <span>Extend line/zone forward in time</span>
        </label>
      </div>`;
    }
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
    const now = this.book.now();
    const how = a.repeat ? 'Repeating' : 'Once';
    const check = a.check === 'close' ? ` · ${tfLabel(a.tf || 300)} close` : '';
    const times = a.count ? ` · ${a.count}×` : '';
    const exp = a.expiresAt && a.status !== 'expired' ? ` · ${fmtExpiryRemaining(a.expiresAt, now, this.app.tz)}` : '';
    if (a.status === 'done') return `Triggered ${this.when(a.lastAt)}${check}`;
    if (a.status === 'expired') return `Expired ${this.when(a.expiresAt)}${times}`;
    if (a.status === 'paused') return `Paused · ${how.toLowerCase()}${check}${times}`;
    const live = this.center.engine.isLive(a.root) ? '' : ' · waiting for live data';
    return `${how}${check}${times}${exp}${live}`;
  }

  renderWaiting() {
    this.book.expireDue();
    for (const row of this.list.querySelectorAll('[data-id]')) {
      const a = this.book.get(row.dataset.id), el = row.querySelector('.al-meta');
      if (a && el) { const text = this.stateText(a); if (el.textContent !== text) el.textContent = text; }
    }
  }

  when(t) { if (t == null) return ''; const tz = this.app.tz; return Date.now() - t < 72000000 ? fmtHM(t, tz) : `${fmtDate(t, tz)}, ${fmtHM(t, tz)}`; }

  renderBulk() {
    const all = this.book.data.items;
    const visible = this.visibleItems();
    const selCount = [...this.selected].filter(id => visible.some(a => a.id === id)).length;
    const allChecked = visible.length > 0 && selCount === visible.length;
    const hasDone = all.some(a => a.status === 'done' || a.status === 'expired');

    if (!visible.length && !hasDone) {
      this.bulkEl.classList.add('hidden');
      this.bulkEl.innerHTML = '';
      return;
    }

    this.bulkEl.classList.remove('hidden');
    if (this.confirmDeleteAll) {
      this.bulkEl.innerHTML = `<span class="al-bulk-warn">Delete all ${visible.length} shown alerts?</span>
        <span class="sp"></span>
        <button type="button" class="al-text" data-act="delete-all-cancel">Cancel</button>
        <button type="button" class="al-text danger" data-act="delete-all">Confirm delete</button>`;
      return;
    }

    if (selCount > 0) {
      const anyLineShown = visible.some(a => this.selected.has(a.id) && a.showLine !== false);
      this.bulkEl.innerHTML = `<label class="al-sel-all"><input type="checkbox" data-sel-all${allChecked ? ' checked' : ''} aria-label="Select all visible alerts"><span>${selCount} selected</span></label>
        <span class="sp"></span>
        <button type="button" class="al-text" data-act="bulk-pause">Pause</button>
        <button type="button" class="al-text" data-act="bulk-resume">Resume</button>
        <button type="button" class="al-text" data-act="${anyLineShown ? 'bulk-hide-lines' : 'bulk-show-lines'}">${anyLineShown ? 'Hide lines' : 'Show lines'}</button>
        <button type="button" class="al-text danger" data-act="bulk-delete">Delete (${selCount})</button>`;
      return;
    }

    this.bulkEl.innerHTML = `<label class="al-sel-all"><input type="checkbox" data-sel-all aria-label="Select all visible alerts"><span>Select</span></label>
      <span class="sp"></span>
      ${hasDone ? '<button type="button" class="al-text" data-act="clear-done">Clear done</button>' : ''}
      ${visible.length > 1 ? '<button type="button" class="al-text danger" data-act="delete-all">Delete all</button>' : ''}`;
  }

  renderList() {
    const all = this.book.data.items;
    const armed = this.book.armed.length;
    const paused = all.filter(a => a.status === 'paused').length;
    const pauseAllBtn = this.el.querySelector('[data-act=pause-all]');
    if (armed > 0) { pauseAllBtn.textContent = 'Pause all'; pauseAllBtn.disabled = false; pauseAllBtn.classList.remove('hidden'); }
    else if (paused > 0) { pauseAllBtn.textContent = 'Resume all'; pauseAllBtn.disabled = false; pauseAllBtn.classList.remove('hidden'); }
    else pauseAllBtn.classList.add('hidden');

    for (const b of this.el.querySelectorAll('.al-filters [data-filter]')) {
      b.classList.toggle('active', b.dataset.filter === this.statusFilter);
    }
    const symBtn = this.el.querySelector('[data-act=sym-only]');
    symBtn.classList.toggle('active', this.onlyCurrentSymbol);
    symBtn.setAttribute('aria-pressed', String(this.onlyCurrentSymbol));

    const items = this.visibleItems();
    const reg = registry();
    this.renderBulk();

    if (!items.length) {
      this.list.innerHTML = all.length
        ? '<div class="al-empty">No alerts match the current search or filter.</div>'
        : '<div class="al-empty">No alerts yet. Type one in plain words above, use the form, or right-click a price or drawing on the chart.</div>';
      return;
    }

    const kindShort = { price: 'PX', indicator: 'IND', drawing: 'DRW', pct: '%' };
    this.list.innerHTML = items.map(a => {
      const sum = alertSummary(a, reg);
      const name = `${symbolName(a.root)} ${sum}`;
      const on = a.status === 'on';
      const verb = on ? 'Pause' : (a.status === 'done' || a.status === 'expired') ? 'Set again' : 'Resume';
      const lineShown = a.showLine !== false;
      const checked = this.selected.has(a.id);
      const btn = (act, tip, ic, cls = '') => `<button type="button" class="obj-btn ${cls}" data-act="${act}" data-tip="${escapeHTML(tip)}" aria-label="${escapeHTML(`${tip}: ${name}`)}">${ic}</button>`;
      return `<div class="al-row${on ? '' : ' off'}${a.id === this.editing ? ' sel' : ''}${a.status === 'expired' ? ' expired' : ''}" role="listitem" data-id="${escapeHTML(a.id)}">
        <input type="checkbox" class="al-chk" data-sel-id="${escapeHTML(a.id)}"${checked ? ' checked' : ''} aria-label="${escapeHTML(`Select alert: ${name}`)}">
        <span class="grow">
          <span class="al-line"><span class="al-kind-pill ${escapeHTML(a.kind)}">${kindShort[a.kind] || 'PX'}</span><b>${escapeHTML(symbolName(a.root))}</b> ${escapeHTML(sum)}</span>
          <small class="al-meta">${escapeHTML(this.stateText(a))}</small>
          ${a.note ? `<small class="al-row-note">${escapeHTML(a.note)}</small>` : ''}
        </span>
        ${btn('line', lineShown ? 'Hide alert line' : 'Show alert line', icon(lineShown ? 'eye' : 'eye-off', 13, 1.7), lineShown ? '' : 'dim')}
        ${btn('toggle', verb, on ? IC.pause : (a.status === 'done' || a.status === 'expired') ? icon('rotate-ccw', 13, 1.8) : IC.play)}
        ${btn('edit', 'Edit', icon('pencil', 13, 1.8))}
        ${btn('delete', 'Delete', icon('trash-2', 13, 1.8), 'del')}
      </div>`;
    }).join('');
  }

  get notifyOn() { return this.book.data.notify && typeof Notification !== 'undefined' && Notification.permission === 'granted'; }

  renderToggles() {
    const set = (k, on, note, disabled = false) => {
      const b = this.el.querySelector(`[data-k=${k}]`);
      b.setAttribute('aria-checked', String(on)); b.disabled = disabled;
      b.querySelector('.switch').classList.toggle('on', on); b.querySelector('small').textContent = note;
    };
    const m = this.center.meta(this.root), missing = typeof Notification === 'undefined' || !window.isSecureContext, denied = !missing && Notification.permission === 'denied';
    set('big', this.book.data.big, `Symbols on open charts · ${symbolName(this.root)} from ${this.app.chartBigMin(this.root)} ${m.quantityUnit || 'contracts'}`);
    const l3 = this.book.data.level3, box = this.el.querySelector('.al-l3'), watch = this.center.level3;
    set('level3', l3.on, watch.summary(this.root));
    box.classList.toggle('hidden', !l3.on);
    if (!box.firstChild) box.innerHTML = LEVEL3_IDS.map(id => `<div class="al-l3-row"><label><input type="checkbox" data-l3="${id}"><span><b>${LEVEL3[id].label}</b><small></small></span></label><input type="number" class="al-field" data-l3="${id}" min="1" max="${MAX_SIZE}" step="1" aria-label="${LEVEL3[id].label}, ${LEVEL3[id].hint}"></div>`).join('')
      + '<p class="al-note">The sizes are starting values, not tuned to a market. One message per symbol and type every 3 seconds. Absorption and strong levels are rules of ours, not something the exchange reports.</p>';
    for (const row of box.querySelectorAll('.al-l3-row')) {
      const [check, size] = row.querySelectorAll('input'), id = check.dataset.l3, why = watch.reason(this.root, id);
      check.checked = l3[id].on; if (document.activeElement !== size) size.value = l3[id].min; size.disabled = !l3[id].on;
      row.querySelector('small').textContent = why || `${LEVEL3[id].hint}${watch.estimated(this.root, id) ? ' (estimated here)' : ''}`;
      row.classList.toggle('off', !!why);
    }
    set('notify', this.notifyOn, missing ? 'Not available in this browser or connection' : denied ? 'Blocked for this site in the browser settings' : 'Alerts while Gravity is in the background', missing || denied);
  }

  renderLog() {
    for (const b of this.el.querySelectorAll('[data-hfilter]')) {
      b.classList.toggle('active', b.dataset.hfilter === this.histKind);
    }
    const q = this.histSearch.trim().toLowerCase();
    const allLog = this.book.data.log;
    const filtered = allLog.filter(e => {
      if (this.histKind === 'big' && e.kind !== 'big') return false;
      if (this.histKind === 'level3' && e.kind !== 'level3') return false;
      if (this.histKind === 'alerts' && (e.kind === 'big' || e.kind === 'level3')) return false;
      if (!q) return true;
      const text = `${symbolName(e.root)} ${e.root} ${e.kind} ${crossedText(e)} ${e.price}`.toLowerCase();
      return text.includes(q);
    });
    this.el.querySelector('[data-act=clear]').classList.toggle('hidden', !allLog.length);
    this.log.innerHTML = filtered.map(e => {
      const desc = crossedText(e);
      const badge = e.check === 'close' ? '<span class="al-badge">close</span>' : '';
      return `<div class="al-hit ${e.dir > 0 ? 'up' : 'down'}" role="listitem" data-t="${e.at}" data-root="${escapeHTML(e.root)}" title="${escapeHTML(`${fmtDate(e.at, this.app.tz)} ${fmtHMS(e.at, this.app.tz)} — click to jump to chart time`)}">
        <time datetime="${new Date(e.at).toISOString()}">${fmtHMS(e.at, this.app.tz)}</time>
        <span class="grow"><b>${escapeHTML(symbolName(e.root))}</b> ${escapeHTML(desc)} ${badge}</span>
        <span class="num">${price(e.price, e.decimals)}</span>
        <button type="button" data-share-alert="${escapeHTML([symbolName(e.root), desc, price(e.price,e.decimals), new Date(e.at).toISOString()].join(' · '))}" aria-label="Share alert">${navigator.share ? 'Share…' : 'Copy'}</button>
      </div>`;
    }).join('') || `<div class="al-empty">${allLog.length ? 'No history entries match your search.' : 'Nothing has triggered yet.'}</div>`;
  }
}
