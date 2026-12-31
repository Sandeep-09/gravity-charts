// Symbol Page: key statistics, period returns (with disabled reasons), sessions
// (using nse-hours.js & holidays.js, never hard-coding NSE close) and contract details.
import { escapeHTML, fmtPrice, fmtVol, fmtCrosshairTime } from '../../util.js';
import { icon } from '../../icons.js';
import {
  formatChangePct,
  formatCompactCurrency,
  formatSignedPrice,
  kindLabel,
} from './model.js';
import { computePeriodReturn, PERIODS, sessionOHLCFromBars } from './periods.js';
import { buildContractDetails, buildSessionInfo } from './sessions.js';
import { drawSparkline } from './sparkline.js';

const pctClass = v => (v > 0 ? 'up' : v < 0 ? 'down' : 'flat');

/**
 * Pure view-model for the Symbol Page (unit-testable without DOM).
 */
export function buildSymbolPageModel(item, { bars = null, now = Date.now(), status = null, holidays = null } = {}) {
  const symKey = item.rawMeta || item.root || item.id;
  const barSession = sessionOHLCFromBars(bars, symKey);
  const dayOpen = item.dayOpen ?? (barSession.covered ? barSession.open : null);
  const dayHigh = item.dayHigh ?? (barSession.covered ? barSession.high : null);
  const dayLow = item.dayLow ?? (barSession.covered ? barSession.low : null);
  const dayRange = dayHigh != null && dayLow != null ? dayHigh - dayLow : null;
  const dayRangePct = dayRange != null && dayLow > 0 ? (dayRange / dayLow) * 100 : null;
  const rangeUnavailableReason = dayOpen == null && Array.isArray(bars) && bars.length > 0 && !barSession.covered
    ? barSession.reason
    : null;

  const periodReturns = PERIODS.map(p => {
    const res = computePeriodReturn(item, p.id, bars);
    return {
      ...p,
      value: res.value,
      supported: res.value != null,
      estimate: res.estimate,
      reason: res.reason,
    };
  });

  const stats = [
    { label: 'Last Price', value: fmtPrice(item.last, item.decimals), note: item.lastTs ? fmtCrosshairTime(item.lastTs, item.tz, 60) : null },
    { label: 'Previous Close', value: fmtPrice(item.prevClose, item.decimals), estimate: item.changeIsEstimate, note: item.changeIsEstimate ? 'Last available prior broker session candle' : null },
    { label: 'Session Change', value: `${formatSignedPrice(item.chg, item.decimals)} (${formatChangePct(item.chgPct, item.changeIsEstimate)})`, cls: pctClass(item.chgPct), estimate: item.changeIsEstimate },
    { label: 'Session Open', value: fmtPrice(dayOpen, item.decimals), note: rangeUnavailableReason },
    { label: 'Day High / Low', value: dayHigh != null && dayLow != null ? `${fmtPrice(dayHigh, item.decimals)} / ${fmtPrice(dayLow, item.decimals)}` : '—', note: rangeUnavailableReason },
    { label: 'Day Range', value: dayRange != null ? `${dayRange.toFixed(item.decimals)} (${dayRangePct != null ? dayRangePct.toFixed(2) + '%' : '—'})` : '—' },
    {
      label: item.exchange === 'NSE' ? 'Session Volume' : '24h Volume',
      value: item.isIndex ? 'Unavailable' : `${fmtVol(item.dayVolume)}${item.quantityUnit ? ' ' + item.quantityUnit : ''}`,
      note: item.isIndex ? 'Index symbol — price only' : null,
      muted: item.isIndex,
    },
    {
      label: item.estValueIsEstimate ? 'Est. Traded Value' : 'Turnover',
      value: item.isIndex ? 'Unavailable' : formatCompactCurrency(item.estValue, item.exchange),
      estimate: !item.isIndex && item.estValueIsEstimate,
      note: item.isIndex
        ? 'Index symbol — price only'
        : (item.estValueIsEstimate
          ? (item.kind === 'FUT' && item.pointValue != null
            ? 'Estimate: last × volume × point value'
            : item.kind === 'FUT' && item.displayVolumeDivisor != null
              ? 'Estimate: last × session units'
              : 'Estimate: last × session volume')
          : null),
      muted: item.isIndex,
    },
    {
      label: 'Captured Delta',
      value: item.isIndex ? 'Unavailable' : (item.dayDelta == null ? '—' : `${item.dayDelta > 0 ? '+' : ''}${fmtVol(item.dayDelta)}`),
      cls: item.isIndex ? '' : pctClass(item.dayDelta),
      estimate: !item.isIndex && item.dayDelta != null && item.flowEstimate,
      note: item.isIndex ? 'Index symbol — price only' : (item.flowEstimate ? 'Trade side estimated from MBP updates' : null),
      muted: item.isIndex,
    },
    {
      label: 'Open Interest',
      value: item.isIndex ? 'Unavailable' : (item.oi == null ? '—' : fmtVol(item.oi)),
      note: item.isIndex ? 'Index symbol — price only' : null,
      muted: item.isIndex,
    },
    { label: 'Order Book', value: item.bookLabel, muted: item.isIndex },
    { label: 'Order Flow', value: item.flowLabel, estimate: item.flowEstimate, muted: item.isIndex },
  ];

  const session = buildSessionInfo(item, { now, status, holidays });
  const contract = buildContractDetails(item);

  return {
    item,
    stats,
    periodReturns,
    session,
    contract,
    hasBars: Array.isArray(bars) && bars.length >= 2,
    barCount: Array.isArray(bars) ? bars.length : 0,
  };
}

/**
 * Pure HTML builder for the Symbol Page (testable without DOM).
 */
export function renderSymbolPageHTML(model, { hasBarLoader = false, backLabel = 'Back to market' } = {}) {
  const { item, stats, periodReturns, session, contract, hasBars, barCount } = model;
  const estBadge = '<em class="mkt-est-tag">estimate</em>';

  const statsHtml = stats.map(st => `<div class="mkt-stat">
    <span class="mkt-k">${escapeHTML(st.label)}${st.estimate ? ' ' + estBadge : ''}</span>
    <strong class="num ${st.cls || ''}${st.muted ? ' mkt-muted' : ''}">${escapeHTML(st.value)}</strong>
    ${st.note ? `<small>${escapeHTML(st.note)}</small>` : ''}
  </div>`).join('');

  const periodsHtml = periodReturns.map(p => `<div class="mkt-ret-cell${p.supported ? '' : ' disabled'}"${!p.supported && p.reason ? ` title="${escapeHTML(p.reason)}"` : ''}>
    <span class="mkt-k">${escapeHTML(p.label)}</span>
    <strong class="num ${p.supported ? pctClass(p.value) : 'mkt-muted'}">${p.supported ? escapeHTML(formatChangePct(p.value, p.estimate)) : '—'}</strong>
    ${!p.supported ? `<small>${escapeHTML(p.reason || 'Unavailable')}</small>` : (p.estimate ? `<small>estimate</small>` : '')}
  </div>`).join('');

  const timelineHtml = session.rthSpan
    ? `<div class="mkt-timeline" role="img" aria-label="${escapeHTML(session.stateLabel)}">
        <div class="mkt-tl-track">
          <span class="mkt-tl-rth" style="left:${(session.rthSpan[0] * 100).toFixed(1)}%;width:${((session.rthSpan[1] - session.rthSpan[0]) * 100).toFixed(1)}%" title="Regular Trading Hours"></span>
          ${session.open ? `<span class="mkt-tl-now" style="left:${(session.progress * 100).toFixed(1)}%"></span>` : ''}
        </div>
        <div class="mkt-tl-labels num"><span>18:00 ET</span><span>RTH</span><span>17:00 ET</span></div>
      </div>`
    : `<div class="mkt-timeline" role="img" aria-label="${escapeHTML(session.stateLabel)}">
        <div class="mkt-tl-track">
          <span class="mkt-tl-rth" style="left:0%;width:100%"></span>
          ${session.open ? `<span class="mkt-tl-now" style="left:${(session.progress * 100).toFixed(1)}%"></span>` : ''}
        </div>
        <div class="mkt-tl-labels num"><span>${escapeHTML(session.segments[0]?.hours || '09:15 IST')}</span><span>${escapeHTML(session.localTime)}</span></div>
      </div>`;

  const holidaysHtml = session.upcomingHolidays.length
    ? `<div class="mkt-subhead">Upcoming ${escapeHTML(session.exchange)} holidays</div>
       <ul class="mkt-hol-mini">
         ${session.upcomingHolidays.map(h => `<li><span class="num">${escapeHTML(h.formattedDate)}</span><strong>${escapeHTML(h.name)}</strong><span class="mkt-tag muted">${escapeHTML(h.type)}</span></li>`).join('')}
       </ul>`
    : '';

  return `<div class="mkt-sym-head">
    <div class="mkt-sym-nav">
      <button type="button" class="mkt-btn" data-sym-back="1" aria-label="${escapeHTML(backLabel)}">${icon('chevron-left', 14, 1.8)}<span>${escapeHTML(backLabel)}</span></button>
      <span class="mkt-spacer"></span>
      <button type="button" class="mkt-btn${item.pinned ? ' on' : ''}" data-sym-pin="${escapeHTML(item.id)}" aria-pressed="${item.pinned}">${item.pinned ? '★ Pinned' : '☆ Pin'}</button>
      <button type="button" class="mkt-btn primary" data-sym-chart="${escapeHTML(item.id)}">${icon('chart-candlestick', 14, 1.7)}<span>Open on chart</span></button>
    </div>
    <div class="mkt-sym-hero">
      <div class="mkt-sym-ident">
        <div class="mkt-sym-title-row">
          <h2>${escapeHTML(item.displaySymbol)}</h2>
          <span class="mkt-tag">${escapeHTML(item.exchange)} · ${escapeHTML(kindLabel(item.kind))}</span>
          ${item.sector ? `<span class="mkt-tag">${escapeHTML(item.sector)}</span>` : ''}
          <span class="mkt-tag${item.isIndex ? ' muted' : item.flowEstimate ? ' warn' : ''}">${escapeHTML(item.flowLabel)}</span>
        </div>
        <p class="mkt-sym-name">${escapeHTML(item.name)} <span class="mkt-muted">(${escapeHTML(item.symbol)})</span></p>
      </div>
      <div class="mkt-sym-quote num">
        <div class="mkt-sym-last">${fmtPrice(item.last, item.decimals)}</div>
        <div class="mkt-sym-chg ${pctClass(item.chgPct)}">
          ${escapeHTML(formatSignedPrice(item.chg, item.decimals))} (${escapeHTML(formatChangePct(item.chgPct, item.changeIsEstimate))})
          ${item.changeIsEstimate ? estBadge : ''}
        </div>
      </div>
    </div>
  </div>

  <div class="mkt-sym-grid">
    <section class="mkt-card mkt-sym-chart-card" aria-label="Price history preview">
      <header class="mkt-card-head">
        <div><h3>Price Preview</h3><span>${hasBars ? `${barCount} loaded bars` : 'Bar history not loaded'}</span></div>
      </header>
      <div class="mkt-sym-plot">
        ${hasBars
          ? `<canvas class="mkt-sym-canvas" aria-label="${escapeHTML(item.displaySymbol)} price preview chart"></canvas>`
          : `<div class="mkt-empty-sm"><span>No bar history supplied for ${escapeHTML(item.displaySymbol)}. Open on chart to inspect full intraday candles.</span>${hasBarLoader ? `<button type="button" class="mkt-btn" data-sym-load-bars="${escapeHTML(item.id)}">Load recent bars</button>` : ''}</div>`}
      </div>
      <div class="mkt-ret-strip" aria-label="Period performance">${periodsHtml}</div>
    </section>

    <section class="mkt-card" aria-label="Key statistics">
      <header class="mkt-card-head"><div><h3>Key Statistics</h3><span>Values from live feed and loaded history only</span></div></header>
      <div class="mkt-stats-grid">${statsHtml}</div>
    </section>

    <section class="mkt-card" aria-label="Trading sessions">
      <header class="mkt-card-head">
        <div><h3>Sessions</h3><span>${escapeHTML(session.exchange)} · ${escapeHTML(session.timezone)} (${escapeHTML(session.tzShort)})</span></div>
        <span class="mkt-pill-state ${session.state}">${escapeHTML(session.stateLabel)}</span>
      </header>
      <div class="mkt-sess-body">
        <div class="mkt-sess-now">
          <strong>${escapeHTML(session.detail)}</strong>
          <span class="num">Exchange clock: ${escapeHTML(session.localDate)} ${escapeHTML(session.localTime)}</span>
        </div>
        ${timelineHtml}
        <dl class="mkt-kv-list">
          ${session.segments.map(seg => `<div class="mkt-kv${seg.active ? ' active' : ''}">
            <dt>${escapeHTML(seg.label)}${seg.active ? ' <span class="mkt-pill-state open">Active</span>' : ''}</dt>
            <dd class="num">${escapeHTML(seg.hours)}${seg.note ? `<small>${escapeHTML(seg.note)}</small>` : ''}</dd>
          </div>`).join('')}
        </dl>
        ${holidaysHtml}
      </div>
    </section>

    <section class="mkt-card" aria-label="Contract details">
      <header class="mkt-card-head"><div><h3>Contract &amp; Feed Details</h3><span>Exchange specifications and data fidelity</span></div></header>
      <dl class="mkt-kv-list">
        ${contract.map(row => `<div class="mkt-kv">
          <dt>${escapeHTML(row.label)}</dt>
          <dd class="num">${escapeHTML(row.value)}${row.estimate ? ' ' + estBadge : ''}${row.note ? `<small>${escapeHTML(row.note)}</small>` : ''}</dd>
        </div>`).join('')}
      </dl>
    </section>
  </div>`;
}

export class SymbolView {
  constructor(host, callbacks = {}) {
    this.host = host;
    this.callbacks = callbacks;
    this.el = document.createElement('div');
    this.el.className = 'mkt-symbol-page';
    host.append(this.el);

    this.el.addEventListener('click', e => {
      const btn = e.target.closest('button');
      if (!btn) return;
      if (btn.dataset.symBack) return this.callbacks.onBack?.();
      if (btn.dataset.symPin) return this.callbacks.onTogglePin?.(btn.dataset.symPin);
      if (btn.dataset.symChart) return this.callbacks.onOpenChart?.(btn.dataset.symChart, e.shiftKey);
      if (btn.dataset.symLoadBars) return this.callbacks.onRequestBars?.(btn.dataset.symLoadBars);
    });
    this.ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => this.paintPreview()) : null;
    this.ro?.observe(this.el);
  }

  paintPreview() {
    if (!this.state?.item || !Array.isArray(this.state.bars) || this.state.bars.length < 2) return;
    const canvas = this.el.querySelector('.mkt-sym-canvas');
    if (canvas) {
      drawSparkline(canvas, this.state.bars, {
        prevClose: this.state.item.prevClose,
        changePct: this.state.item.chgPct,
        decimals: this.state.item.decimals,
        tz: this.state.item.tz,
        showAxis: true,
      });
    }
  }

  render(state) {
    this.state = state;
    const { item, bars = null, now = Date.now(), status = null, holidays = null, hasBarLoader = false, backLabel = 'Back to market' } = state;
    if (!item) {
      this.el.innerHTML = `<div class="mkt-empty" role="status"><strong>Symbol not found</strong><span>Select a symbol from the heatmap, overview, or screener to inspect its statistics, sessions and contract details.</span><button type="button" class="mkt-btn" data-sym-back="1">Return to market</button></div>`;
      return;
    }
    const model = buildSymbolPageModel(item, { bars, now, status, holidays });
    this.el.innerHTML = renderSymbolPageHTML(model, { hasBarLoader, backLabel });
    if (model.hasBars) this.paintPreview();
  }

  destroy() {
    this.ro?.disconnect();
    this.el.remove();
  }
}
