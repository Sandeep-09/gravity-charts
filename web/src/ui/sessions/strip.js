// Compact sessions strip for the status bar or toolbar, opening the detailed Sessions pop-up on click.
import { icon } from '../../icons.js';
import { escapeHTML } from '../../util.js';
import { SESSION_IDS, evaluateAllSessions } from './calendar.js';
import { buildEvalOptions, loadSessionPrefs, normalizeSessionPrefs, openSessionsPopup } from './popup.js';

const HOLIDAY_REFRESH_MS = 10 * 60000;

export function renderStripHTML(snapshots, { pinned = SESSION_IDS, openPopupId = null } = {}) {
  const pinnedSet = new Set(pinned);
  const shown = snapshots.filter(s => pinnedSet.has(s.id));
  const hiddenCount = snapshots.length - shown.length;

  const pills = shown.map(s => {
    const label = `${s.name}: ${s.stateLabel}, ${s.countdownText}. Open market sessions.`;
    const expanded = openPopupId === s.id;
    return `<button type="button" class="sess-pill ${s.tone}${s.open ? ' is-open' : ''}${expanded ? ' open' : ''}" data-sid="${escapeHTML(s.id)}" aria-label="${escapeHTML(label)}" aria-haspopup="dialog" aria-expanded="${expanded}" data-tip="${escapeHTML(`${s.name} (${s.venue}) · ${s.stateLabel} · ${s.countdownText}`)}">
      <i class="sess-dot ${s.tone}" aria-hidden="true"></i>
      <span class="sess-code">${escapeHTML(s.short)}</span>
      <span class="sess-cd tabnum">${escapeHTML(s.countdown)}</span>
    </button>`;
  }).join('');

  const more = hiddenCount > 0
    ? `<button type="button" class="sess-pill sess-more${openPopupId === 'all' ? ' open' : ''}" data-sid="all" aria-label="Show all ${snapshots.length} market sessions" aria-haspopup="dialog" aria-expanded="${openPopupId === 'all'}" data-tip="All market sessions">${icon('globe', 12, 1.8)}<span>+${hiddenCount}</span></button>`
    : '';

  return pills + more;
}

export class SessionsStrip {
  constructor(host, opts = {}) {
    this.opts = opts;
    this.app = opts.app || null;
    this.nowFn = typeof opts.now === 'function' ? opts.now : () => Date.now();
    this.holidays = opts.holidays || null;
    this.marketStatus = opts.marketStatus || null;
    this.symbolMeta = opts.symbolMeta || null;
    this.prefs = normalizeSessionPrefs(opts.prefs || loadSessionPrefs());
    this.popup = null;
    this.openPopupId = null;
    this.destroyed = false;
    this.lastHtml = '';
    this.lastHolidaysAt = 0;

    this.el = document.createElement('div');
    this.el.className = 'sess-strip';
    this.el.setAttribute('role', 'region');
    this.el.setAttribute('aria-label', 'Market sessions');
    if (host) host.append(this.el);

    this.onClick = e => {
      const btn = e.target.closest('button[data-sid]');
      if (!btn) return;
      const sid = btn.dataset.sid;
      if (this.popup && this.openPopupId === sid) {
        this.closePopup();
        return;
      }
      this.openPopup(btn, sid === 'all' ? null : sid);
    };
    this.onKeyDown = e => {
      const btn = e.target.closest('button[data-sid]');
      if (!btn) return;
      const buttons = [...this.el.querySelectorAll('button[data-sid]')];
      const idx = buttons.indexOf(btn);
      if (idx < 0) return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        buttons[(idx + 1) % buttons.length]?.focus();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        buttons[(idx - 1 + buttons.length) % buttons.length]?.focus();
      }
    };
    this.el.addEventListener('click', this.onClick);
    this.el.addEventListener('keydown', this.onKeyDown);

    this.render();
    if (opts.autoTick !== false) {
      this.timer = setInterval(() => {
        if (this.shouldRefreshHolidays()) this.loadHolidays();
        this.render();
      }, opts.intervalMs || 1000);
    }
    if (this.shouldRefreshHolidays()) this.loadHolidays();
  }

  shouldRefreshHolidays() {
    if (this.opts.fetchHolidays === false) return false;
    if (this.opts.holidays && !this.opts.loadHolidays) return false;
    if (typeof fetch !== 'function' && typeof this.opts.loadHolidays !== 'function') return false;
    return Date.now() - this.lastHolidaysAt > HOLIDAY_REFRESH_MS;
  }

  async loadHolidays() {
    this.lastHolidaysAt = Date.now();
    try {
      const loader = this.opts.loadHolidays || (async () => {
        const res = await fetch('/api/holidays', { cache: 'no-store' });
        if (!res.ok) return null;
        return res.json();
      });
      const data = await loader();
      if (!this.destroyed && data && (data.exchanges || data.NSE || data.CME)) {
        this.holidays = data;
        this.render();
        this.popup?.refresh?.();
      }
    } catch {
      // Optional endpoint; regular hours and DST remain accurate without it.
    }
  }

  getSymbolMeta() {
    if (typeof this.opts.getSymbolMeta === 'function') return this.opts.getSymbolMeta();
    if (this.symbolMeta) return this.symbolMeta;
    const ch = this.app?.active;
    return ch?.sym?.meta || (ch?.s?.root ? { root: ch.s.root } : null);
  }

  getMarketStatus() {
    if (typeof this.opts.getMarketStatus === 'function') return this.opts.getMarketStatus();
    if (this.marketStatus) return this.marketStatus;
    return this.app?.hub?.status || this.app?.active?.sym?.hub?.status || null;
  }

  getDisplayTz() {
    if (typeof this.opts.getDisplayTz === 'function') return this.opts.getDisplayTz();
    if (this.opts.displayTz) return this.opts.displayTz;
    return this.app?.tz || null;
  }

  evalOptions() {
    return buildEvalOptions(this.prefs, {
      holidays: this.holidays,
      marketStatus: this.getMarketStatus(),
      symbolMeta: this.getSymbolMeta(),
    });
  }

  snapshots() {
    return evaluateAllSessions(this.nowFn(), this.evalOptions());
  }

  render() {
    if (this.destroyed) return;
    const snaps = this.snapshots();
    const html = renderStripHTML(snaps, { pinned: this.prefs.pinned, openPopupId: this.openPopupId });
    if (html === this.lastHtml) return;
    const activeSid = document.activeElement && this.el.contains(document.activeElement)
      ? document.activeElement.dataset.sid : null;
    this.lastHtml = html;
    this.el.innerHTML = html;
    if (activeSid) {
      this.el.querySelector(`button[data-sid="${activeSid}"]`)?.focus();
    }
  }

  openPopup(anchor = null, focusId = null) {
    this.closePopup();
    this.openPopupId = focusId || 'all';
    this.render();
    const liveAnchor = (anchor && anchor.isConnected ? anchor : null)
      || this.el.querySelector(`button[data-sid="${this.openPopupId}"]`)
      || this.el.querySelector('button[data-sid]')
      || this.el;
    this.popup = openSessionsPopup(liveAnchor, {
      now: this.nowFn,
      prefs: this.prefs,
      focusId,
      align: this.opts.align || 'right',
      layer: this.opts.layer || null,
      intervalMs: this.opts.intervalMs || 1000,
      getHolidays: () => this.holidays,
      getMarketStatus: () => this.getMarketStatus(),
      getSymbolMeta: () => this.getSymbolMeta(),
      getDisplayTz: () => this.getDisplayTz(),
      onPrefsChange: next => {
        this.prefs = normalizeSessionPrefs(next);
        this.render();
        this.opts.onPrefsChange?.(this.prefs);
      },
      onClose: () => {
        this.popup = null;
        this.openPopupId = null;
        if (!this.destroyed) this.render();
      },
    });
  }

  closePopup() {
    if (this.popup) {
      const p = this.popup;
      this.popup = null;
      this.openPopupId = null;
      p.close();
    }
  }

  setNow(fn) {
    this.nowFn = typeof fn === 'function' ? fn : () => fn;
    this.render();
    this.popup?.refresh?.();
  }

  setHolidays(data) {
    this.holidays = data;
    this.render();
    this.popup?.refresh?.();
  }

  setMarketStatus(data) {
    this.marketStatus = data;
    this.render();
    this.popup?.refresh?.();
  }

  setSymbolMeta(meta) {
    this.symbolMeta = meta;
    this.render();
    this.popup?.refresh?.();
  }

  destroy() {
    this.destroyed = true;
    clearInterval(this.timer);
    this.closePopup();
    this.el.removeEventListener('click', this.onClick);
    this.el.removeEventListener('keydown', this.onKeyDown);
    this.el.remove();
  }
}

export function mountSessionsStrip(host, opts = {}) {
  return new SessionsStrip(host, opts);
}
