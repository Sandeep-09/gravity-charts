// Sessions pop-up: 24-hour UTC timeline + detailed cards for New York, London, Tokyo, CME and NSE.
import { icon } from '../../icons.js';
import { DAY, escapeHTML, localParts, pad2, store, tzLabel } from '../../util.js';
import { openPopover } from '../popover.js';
import {
  SESSION_IDS,
  evaluateAllSessions,
  formatLocalClock,
  tzShortName,
  utcDaySegments,
} from './calendar.js';

export const DEFAULT_SESSION_PREFS = Object.freeze({
  pinned: Object.freeze([...SESSION_IDS]),
  nseMode: 'auto', // 'auto' | 'cash' | 'fo'
  cmeProduct: 'auto', // 'auto' | 'equity' | 'metals'
});

export function normalizeSessionPrefs(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const pinnedRaw = Array.isArray(src.pinned) ? src.pinned.filter(id => SESSION_IDS.includes(id)) : [...SESSION_IDS];
  const pinned = [...new Set(pinnedRaw)];
  const nseMode = ['auto', 'cash', 'fo'].includes(src.nseMode) ? src.nseMode : 'auto';
  const cmeProduct = ['auto', 'equity', 'metals'].includes(src.cmeProduct) ? src.cmeProduct : 'auto';
  return { pinned: pinned.length ? pinned : [...SESSION_IDS], nseMode, cmeProduct };
}

export function loadSessionPrefs() {
  return normalizeSessionPrefs(store.get('sessions', DEFAULT_SESSION_PREFS));
}

export function saveSessionPrefs(prefs) {
  const clean = normalizeSessionPrefs(prefs);
  store.set('sessions', clean);
  return clean;
}

export function buildEvalOptions(prefs, opts = {}) {
  const clean = normalizeSessionPrefs(prefs);
  const symbolMeta = typeof opts.getSymbolMeta === 'function' ? opts.getSymbolMeta() : opts.symbolMeta || null;
  const holidays = typeof opts.getHolidays === 'function' ? opts.getHolidays() : opts.holidays || null;
  const marketStatus = typeof opts.getMarketStatus === 'function' ? opts.getMarketStatus() : opts.marketStatus || null;
  return {
    holidays,
    marketStatus,
    symbolMeta,
    ...(clean.nseMode === 'fo' ? { nseFutures: true } : clean.nseMode === 'cash' ? { nseFutures: false } : {}),
    ...(clean.cmeProduct === 'metals' ? { cmeProduct: 'metals' } : clean.cmeProduct === 'equity' ? { cmeProduct: 'equity' } : {}),
  };
}

function fmtIntervalInTz(intervals, tz, now) {
  if (!intervals?.length) return '';
  const fmt = ts => {
    const p = localParts(ts, tz);
    return `${pad2(p.h)}:${pad2(p.mi)}`;
  };
  return `${intervals.map(iv => `${fmt(iv.start)}–${fmt(iv.end)}`).join(', ')} ${tzShortName(tz, now)}`;
}

export function renderTimelineHTML(snapshots, now, evalOpts = {}) {
  const nowFrac = (((now % DAY) + DAY) % DAY) / DAY;
  const ticks = [0, 6, 12, 18, 24];
  const rows = snapshots.map(s => {
    const segs = utcDaySegments(s.id, now, evalOpts);
    const bars = segs.map(seg => {
      const left = (seg.startFrac * 100).toFixed(2);
      const width = Math.max(0.6, (seg.endFrac - seg.startFrac) * 100).toFixed(2);
      return `<span class="sess-tl-bar ${s.tone}" style="left:${left}%;width:${width}%"></span>`;
    }).join('');
    return `<div class="sess-tl-row">
      <span class="sess-tl-lbl">${escapeHTML(s.short)}</span>
      <div class="sess-tl-track">${bars}</div>
    </div>`;
  }).join('');
  return `<div class="sess-timeline" role="img" aria-label="24-hour UTC session schedule">
    <div class="sess-tl-axis">${ticks.map(h => `<span style="left:${(h / 24 * 100).toFixed(2)}%">${pad2(h)}</span>`).join('')}</div>
    <div class="sess-tl-grid">
      ${rows}
      <div class="sess-tl-now-wrap" aria-hidden="true"><span class="sess-tl-now" style="left:${(nowFrac * 100).toFixed(2)}%"></span></div>
    </div>
  </div>`;
}

export function renderSessionCardHTML(s, { pinned = true, focused = false, displayTz = null, now = Date.now() } = {}) {
  const altHours = displayTz && displayTz !== s.tz && s.todayIntervals.length
    ? fmtIntervalInTz(s.todayIntervals, displayTz, now)
    : '';
  const verb = s.nextEvent === 'close' ? 'Closes' : s.nextEvent === 'break' ? 'Break' : s.nextEvent === 'reopen' ? 'Reopens' : 'Opens';
  const holidayLine = s.holiday
    ? `<span class="sess-hol ${s.holiday.type === 'closed' ? 'off' : 'warn'}">${escapeHTML(s.holiday.name)}</span>`
    : s.warning
      ? `<span class="sess-hol warn">${escapeHTML(s.warning)}</span>`
      : s.nextHoliday
        ? `<span class="sess-hol muted">Next: ${escapeHTML(s.nextHoliday.name)} · ${escapeHTML(s.nextHoliday.relative)} (${escapeHTML(s.nextHoliday.longDate)})</span>`
        : '';
  const progressBar = s.progress != null
    ? `<div class="sess-prog" aria-hidden="true"><span style="width:${(s.progress * 100).toFixed(1)}%"></span></div>`
    : '';

  return `<article class="sess-card${focused ? ' focused' : ''}${s.open ? ' is-open' : ''}" data-sid="${escapeHTML(s.id)}">
    <div class="sess-card-top">
      <div class="sess-card-title">
        <i class="sess-dot ${s.tone}" aria-hidden="true"></i>
        <strong>${escapeHTML(s.name)}</strong>
        <span class="sess-venue">${escapeHTML(s.venue)}</span>
      </div>
      <div class="sess-card-right">
        <span class="sess-badge ${s.tone}">${escapeHTML(s.stateLabel)}</span>
        <button type="button" class="sess-pin${pinned ? ' on' : ''}" data-pin="${escapeHTML(s.id)}" aria-pressed="${pinned}" aria-label="${pinned ? 'Unpin' : 'Pin'} ${escapeHTML(s.name)} in strip" data-tip="${pinned ? 'Remove from strip' : 'Show in strip'}">${icon('star', 13, 1.7)}</button>
      </div>
    </div>
    <div class="sess-card-mid">
      <div class="sess-clock-col">
        <span class="sess-local tabnum">${escapeHTML(s.localTime)}</span>
        <span class="sess-tz">${escapeHTML(s.tzAbbr)} · ${escapeHTML(s.tzOffsetLabel)}${s.isDst ? ' · DST' : ''}</span>
      </div>
      <div class="sess-cd-col">
        <span class="sess-cd-lbl">${escapeHTML(verb)} in</span>
        <span class="sess-cd-val tabnum">${escapeHTML(s.countdownLong)}</span>
      </div>
    </div>
    ${progressBar}
    <div class="sess-card-foot">
      <span class="sess-hours tabnum">${escapeHTML(s.hoursLabel)}${altHours ? ` <span class="sess-hours-alt">(${escapeHTML(altHours)})</span>` : ''}</span>
      ${holidayLine}
    </div>
  </article>`;
}

export function renderPopupHTML(snapshots, { now, prefs, evalOpts = {}, focusId = null, displayTz = null } = {}) {
  const clean = normalizeSessionPrefs(prefs);
  const openCount = snapshots.filter(s => s.open).length;
  const utcClock = formatLocalClock(now, 'UTC');
  const localTzNote = displayTz && displayTz !== 'UTC'
    ? `${formatLocalClock(now, displayTz)} ${tzShortName(displayTz, now)} (${tzLabel(displayTz, now)})`
    : '';
  const segBtn = (group, val, label, active) =>
    `<button type="button" class="sess-seg-btn${active ? ' active' : ''}" data-${group}="${val}" aria-pressed="${active}">${escapeHTML(label)}</button>`;

  return `<div class="sess-pop-head">
      <div class="sess-pop-title">
        <span class="sess-pop-ic">${icon('globe', 14, 1.8)}</span>
        <span>Market sessions</span>
        <span class="sess-pop-cnt">${openCount}/${snapshots.length} open</span>
      </div>
      <div class="sess-pop-clocks tabnum">
        <span>${escapeHTML(utcClock)} UTC</span>
        ${localTzNote ? `<span class="sess-pop-tz">${escapeHTML(localTzNote)}</span>` : ''}
      </div>
      <button type="button" class="sess-pop-close" data-act="close" aria-label="Close sessions">${icon('x', 14, 1.8)}</button>
    </div>
    <div class="sess-pop-controls">
      <div class="sess-ctl" role="group" aria-label="NSE session hours">
        <span class="sess-ctl-lbl">NSE</span>
        ${segBtn('nse', 'auto', 'Auto', clean.nseMode === 'auto')}
        ${segBtn('nse', 'cash', 'Cash', clean.nseMode === 'cash')}
        ${segBtn('nse', 'fo', 'F&O', clean.nseMode === 'fo')}
      </div>
      <div class="sess-ctl" role="group" aria-label="CME product calendar">
        <span class="sess-ctl-lbl">CME</span>
        ${segBtn('cme', 'auto', 'Auto', clean.cmeProduct === 'auto')}
        ${segBtn('cme', 'equity', 'Equity', clean.cmeProduct === 'equity')}
        ${segBtn('cme', 'metals', 'Metals', clean.cmeProduct === 'metals')}
      </div>
    </div>
    ${renderTimelineHTML(snapshots, now, evalOpts)}
    <div class="sess-cards">${snapshots.map(s => renderSessionCardHTML(s, {
      pinned: clean.pinned.includes(s.id),
      focused: focusId === s.id,
      displayTz,
      now,
    })).join('')}</div>`;
}

/**
 * Open the Sessions pop-up anchored to `anchor`.
 * Uses Gravity's shared #layer popover when present, or falls back to opts.layer / document.body.
 */
export function openSessionsPopup(anchor, opts = {}) {
  const getNow = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const getDisplayTz = typeof opts.getDisplayTz === 'function' ? opts.getDisplayTz : () => opts.displayTz || null;
  let prefs = normalizeSessionPrefs(opts.prefs || loadSessionPrefs());
  let timer = 0;
  let popEl = null;
  let closeFn = null;
  let lastHtml = '';

  const update = () => {
    if (!popEl || !popEl.isConnected) return;
    const now = getNow();
    const evalOpts = buildEvalOptions(prefs, opts);
    const snapshots = evaluateAllSessions(now, evalOpts);
    const html = renderPopupHTML(snapshots, {
      now,
      prefs,
      evalOpts,
      focusId: opts.focusId || null,
      displayTz: getDisplayTz(),
    });
    if (html === lastHtml) return;
    const active = document.activeElement;
    const focusKey = active && popEl.contains(active)
      ? (active.dataset.pin ? ['pin', active.dataset.pin]
        : active.dataset.nse ? ['nse', active.dataset.nse]
          : active.dataset.cme ? ['cme', active.dataset.cme]
            : active.dataset.act ? ['act', active.dataset.act] : null)
      : null;
    lastHtml = html;
    popEl.innerHTML = html;
    if (focusKey) {
      popEl.querySelector(`[data-${focusKey[0]}="${focusKey[1]}"]`)?.focus();
    }
  };

  const onClick = e => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.act === 'close') {
      closeFn?.();
      anchor?.focus?.();
      return;
    }
    if (btn.dataset.pin) {
      const id = btn.dataset.pin;
      const set = new Set(prefs.pinned);
      if (set.has(id) && set.size > 1) set.delete(id);
      else set.add(id);
      prefs = saveSessionPrefs({ ...prefs, pinned: SESSION_IDS.filter(x => set.has(x)) });
      opts.onPrefsChange?.(prefs);
      update();
      return;
    }
    if (btn.dataset.nse) {
      prefs = saveSessionPrefs({ ...prefs, nseMode: btn.dataset.nse });
      opts.onPrefsChange?.(prefs);
      update();
      return;
    }
    if (btn.dataset.cme) {
      prefs = saveSessionPrefs({ ...prefs, cmeProduct: btn.dataset.cme });
      opts.onPrefsChange?.(prefs);
      update();
    }
  };

  const cleanup = () => {
    clearInterval(timer);
    timer = 0;
    opts.onClose?.();
  };

  const mountBody = (el, close) => {
    popEl = el;
    closeFn = close;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Market sessions');
    el.addEventListener('click', onClick);
    update();
    timer = setInterval(update, opts.intervalMs || 1000);
  };

  if (document.getElementById('layer')) {
    const el = openPopover(anchor, mountBody, {
      align: opts.align || 'right',
      cls: 'sess-popover',
      onClose: cleanup,
    });
    if (!el) return null;
    return { el, close: () => closeFn?.(), refresh: update };
  }

  // Fallback when #layer is absent (e.g. standalone demo page without full app shell)
  const host = opts.layer || document.body;
  const el = document.createElement('div');
  el.className = 'popover sess-popover';
  host.append(el);
  const close = () => {
    el.remove();
    anchor?.classList?.remove('open');
    document.removeEventListener('pointerdown', onDoc, true);
    document.removeEventListener('keydown', onKey, true);
    cleanup();
  };
  const onDoc = e => { if (!el.contains(e.target) && (!anchor || !anchor.contains(e.target))) close(); };
  const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); anchor?.focus?.(); } };
  mountBody(el, close);
  anchor?.classList?.add('open');
  if (anchor && typeof anchor.getBoundingClientRect === 'function') {
    const r = anchor.getBoundingClientRect();
    const w = el.offsetWidth || 410;
    const h = el.offsetHeight || 460;
    const x = Math.max(8, Math.min((window.innerWidth || 1280) - w - 8, opts.align === 'left' ? r.left : r.right - w));
    let y = r.bottom + 6;
    if (y + h > (window.innerHeight || 800) - 8) y = Math.max(8, r.top - h - 6);
    el.style.left = Math.round(x) + 'px';
    el.style.top = Math.round(y) + 'px';
  }
  setTimeout(() => {
    document.addEventListener('pointerdown', onDoc, true);
    document.addEventListener('keydown', onKey, true);
  }, 0);
  return { el, close, refresh: update };
}
