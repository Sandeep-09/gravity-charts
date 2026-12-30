// Market Overview view: market breadth summary, futures & indices live strip,
// and ranked cards for Most Active, Top Gainers and Top Losers.
import { escapeHTML, fmtPrice, fmtVol } from '../../util.js';
import { icon } from '../../icons.js';
import {
  computeOverview,
  formatChangePct,
  formatCompactCurrency,
  shortKindLabel,
} from './model.js';
import { PERIOD_MAP } from './periods.js';
import { buildSessionInfo } from './sessions.js';
import { drawSparkline } from './sparkline.js';

const SCOPES = [
  { id: 'ALL', label: 'All symbols' },
  { id: 'EQ', label: 'NSE F&O stocks' },
  { id: 'FUT', label: 'Futures' },
  { id: 'INDEX', label: 'Indices' },
];

function pctClass(v) {
  return v > 0 ? 'up' : v < 0 ? 'down' : 'flat';
}

function renderRankRow(entry, rank, { activityBy = 'volume', hasBars = false, showActivity = false } = {}) {
  const it = entry.item;
  const metricText = showActivity
    ? (activityBy === 'estValue'
      ? `${formatCompactCurrency(it.estValue, it.exchange)}${it.estValueIsEstimate ? ' est.' : ''}`
      : `${fmtVol(it.dayVolume)} ${it.quantityUnit || ''}`.trim())
    : (it.isIndex ? 'Price only' : fmtVol(it.dayVolume));
  return `<div class="mkt-rank-row" role="listitem" tabindex="0" data-open-sym="${escapeHTML(it.id)}">
    <span class="mkt-rank-num num">${rank}</span>
    <span class="mkt-rank-sym">
      <strong>${escapeHTML(it.displaySymbol)} <i class="mkt-badge">${shortKindLabel(it.kind)}</i></strong>
      <small>${escapeHTML(it.name)}</small>
    </span>
    ${hasBars ? `<canvas class="mkt-mini-spark" data-spark-id="${escapeHTML(it.id)}" width="58" height="22" aria-hidden="true"></canvas>` : ''}
    <span class="mkt-rank-px num">
      <b>${fmtPrice(it.last, it.decimals)}</b>
      <small class="${pctClass(entry.chgPct)}">${escapeHTML(formatChangePct(entry.chgPct, entry.chgEstimate))}</small>
    </span>
    <span class="mkt-rank-vol num" title="${escapeHTML(it.isIndex ? 'Index symbol — price only' : (it.quantityUnit || ''))}">${escapeHTML(metricText)}</span>
    <button type="button" class="mkt-icon-btn" data-chart-sym="${escapeHTML(it.id)}" aria-label="Open ${escapeHTML(it.displaySymbol)} on chart" title="Open on chart">${icon('chart-candlestick', 13, 1.6)}</button>
  </div>`;
}

/**
 * Pure HTML renderer for Overview (testable without DOM).
 */
export function renderOverviewHTML({
  overview,
  scope = 'ALL',
  periodId = 'session',
  activityBy = 'volume',
  barsById = null,
  now = Date.now(),
  status = null,
  holidays = null,
}) {
  const { breadth, mostActive, gainers, losers, futuresAndIndices, omittedFromActive } = overview;
  const periodLabel = PERIOD_MAP[periodId]?.longLabel || 'Session';
  const denom = Math.max(1, breadth.advancers + breadth.decliners + breadth.unchanged);
  const advW = (breadth.advancers / denom) * 100;
  const flatW = (breadth.unchanged / denom) * 100;
  const decW = (breadth.decliners / denom) * 100;

  const hasAnyBars = Boolean(barsById && (barsById instanceof Map ? barsById.size > 0 : Object.keys(barsById).length > 0));
  const barsFor = id => (barsById instanceof Map ? barsById.get(id) : barsById?.[id]);

  const scopeBtns = SCOPES.map(s => `<button type="button" class="mkt-chip${scope === s.id ? ' on' : ''}" data-ov-scope="${s.id}" aria-pressed="${scope === s.id}">${escapeHTML(s.label)}</button>`).join('');

  const stripHtml = futuresAndIndices.length
    ? `<section class="mkt-strip" aria-label="Futures and indices">
        ${futuresAndIndices.map(entry => {
          const it = entry.item;
          const sess = buildSessionInfo(it, { now, status, holidays });
          const volLine = it.isIndex
            ? '<span class="mkt-tag muted">Price only</span>'
            : `<span class="num">${fmtVol(it.dayVolume)} ${escapeHTML(it.quantityUnit || '')}</span>`;
          return `<div class="mkt-strip-card" tabindex="0" role="button" data-open-sym="${escapeHTML(it.id)}" aria-label="${escapeHTML(it.displaySymbol)} ${fmtPrice(it.last, it.decimals)} ${formatChangePct(entry.chgPct, entry.chgEstimate)}">
            <div class="mkt-strip-top">
              <strong>${escapeHTML(it.displaySymbol)}</strong>
              <span class="mkt-pill-state ${sess.state}">${escapeHTML(sess.open ? 'Open' : sess.holiday ? 'Holiday' : 'Closed')}</span>
            </div>
            <div class="mkt-strip-name">${escapeHTML(it.name)} · ${escapeHTML(it.exchange)}</div>
            <div class="mkt-strip-val num">
              <b>${fmtPrice(it.last, it.decimals)}</b>
              <span class="${pctClass(entry.chgPct)}">${escapeHTML(formatChangePct(entry.chgPct, entry.chgEstimate))}</span>
            </div>
            <div class="mkt-strip-foot">${volLine}</div>
          </div>`;
        }).join('')}
      </section>`
    : '';

  const renderCard = (title, subtitle, list, emptyMsg, opts = {}) => `<section class="mkt-card" aria-label="${escapeHTML(title)}">
    <header class="mkt-card-head">
      <div><h3>${escapeHTML(title)}</h3><span>${escapeHTML(subtitle)}</span></div>
      ${opts.headerExtra || ''}
    </header>
    <div class="mkt-rank-list" role="list">
      ${list.length
        ? list.map((e, i) => renderRankRow(e, i + 1, {
          activityBy,
          hasBars: hasAnyBars && Array.isArray(barsFor(e.item.id)) && barsFor(e.item.id).length >= 2,
          showActivity: opts.showActivity,
        })).join('')
        : `<div class="mkt-empty-sm">${escapeHTML(emptyMsg)}</div>`}
    </div>
    ${opts.footerNote ? `<footer class="mkt-card-foot">${escapeHTML(opts.footerNote)}</footer>` : ''}
  </section>`;

  const activeToggle = `<div class="mkt-mini-seg" role="group" aria-label="Rank most active by">
    <button type="button" class="${activityBy === 'volume' ? 'on' : ''}" data-ov-act="volume" aria-pressed="${activityBy === 'volume'}">Volume</button>
    <button type="button" class="${activityBy === 'estValue' ? 'on' : ''}" data-ov-act="estValue" aria-pressed="${activityBy === 'estValue'}" title="Estimated traded value (last × volume)">Est. val</button>
  </div>`;

  const omittedFoot = omittedFromActive > 0
    ? `${omittedFromActive} symbol${omittedFromActive === 1 ? '' : 's'} without volume omitted (e.g. price-only index).`
    : '';

  return `<div class="mkt-toolbar" role="toolbar" aria-label="Overview scope">
    <div class="mkt-grp" role="group" aria-label="Universe scope">${scopeBtns}</div>
    <span class="mkt-spacer"></span>
    <span class="mkt-meta-note">Showing <b>${breadth.total}</b> symbols (${breadth.eqCount} EQ · ${breadth.futCount} FUT · ${breadth.idxCount} IDX) · Period: <b>${escapeHTML(periodLabel)}</b></span>
  </div>
  <section class="mkt-breadth" aria-label="Market breadth">
    <div class="mkt-breadth-stats">
      <div><span class="mkt-k">Advancing</span><strong class="up num">${breadth.advancers}</strong></div>
      <div><span class="mkt-k">Declining</span><strong class="down num">${breadth.decliners}</strong></div>
      <div><span class="mkt-k">Unchanged</span><strong class="num">${breadth.unchanged}</strong></div>
      <div><span class="mkt-k">No data</span><strong class="num">${breadth.noChange}</strong></div>
      <div><span class="mkt-k">Median (${escapeHTML(PERIOD_MAP[periodId]?.label || '1D')})</span><strong class="num ${pctClass(breadth.medianPct)}">${escapeHTML(formatChangePct(breadth.medianPct))}</strong></div>
      <div><span class="mkt-k">Universe avg</span><strong class="num ${pctClass(breadth.avgPct)}">${escapeHTML(formatChangePct(breadth.avgPct))}</strong></div>
    </div>
    <div class="mkt-breadth-bar" role="img" aria-label="${breadth.advancers} advancing, ${breadth.unchanged} unchanged, ${breadth.decliners} declining">
      <i class="b-up" style="width:${advW.toFixed(1)}%"></i>
      <i class="b-flat" style="width:${flatW.toFixed(1)}%"></i>
      <i class="b-down" style="width:${decW.toFixed(1)}%"></i>
    </div>
  </section>
  ${stripHtml}
  <div class="mkt-overview-grid">
    ${renderCard('Most Active', activityBy === 'estValue' ? 'By est. traded value (estimate)' : 'By session / 24h volume', mostActive, 'No symbols with reported volume in this scope.', { headerExtra: activeToggle, showActivity: true, footerNote: omittedFoot })}
    ${renderCard('Top Gainers', `Highest ${periodLabel} return`, gainers, `No positive movers for ${periodLabel}.`)}
    ${renderCard('Top Losers', `Lowest ${periodLabel} return`, losers, `No negative movers for ${periodLabel}.`)}
  </div>`;
}

export class OverviewView {
  constructor(host, callbacks = {}) {
    this.host = host;
    this.callbacks = callbacks;
    this.el = document.createElement('div');
    this.el.className = 'mkt-overview';
    host.append(this.el);

    this.el.addEventListener('click', e => {
      const btn = e.target.closest('button');
      if (btn) {
        if (btn.dataset.ovScope) return this.callbacks.onChange?.({ scope: btn.dataset.ovScope });
        if (btn.dataset.ovAct) return this.callbacks.onChange?.({ activityBy: btn.dataset.ovAct });
        if (btn.dataset.chartSym) {
          e.stopPropagation();
          return this.callbacks.onOpenChart?.(btn.dataset.chartSym, e.shiftKey);
        }
      }
      const row = e.target.closest('[data-open-sym]');
      if (row) this.callbacks.onSelectSymbol?.(row.dataset.openSym);
    });

    this.el.addEventListener('keydown', e => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (e.target.closest('button')) return;
      const row = e.target.closest('[data-open-sym]');
      if (row) {
        e.preventDefault();
        this.callbacks.onSelectSymbol?.(row.dataset.openSym);
      }
    });
  }

  render(state) {
    this.state = state;
    const { items = [], scope = 'ALL', periodId = 'session', activityBy = 'volume', barsById = null, now = Date.now(), status = null, holidays = null } = state;
    const scoped = scope === 'ALL' ? items : items.filter(it => it.kind === scope);
    const overview = computeOverview(scoped, { periodId, barsById, limit: 10, activityBy });

    this.el.innerHTML = renderOverviewHTML({
      overview,
      scope,
      periodId,
      activityBy,
      barsById,
      now,
      status,
      holidays,
    });

    // Paint inline mini sparklines for rows that have real bar history.
    if (barsById) {
      const byId = new Map(scoped.map(it => [it.id, it]));
      for (const canvas of this.el.querySelectorAll('canvas[data-spark-id]')) {
        const id = canvas.dataset.sparkId;
        const bars = barsById instanceof Map ? barsById.get(id) : barsById[id];
        const it = byId.get(id);
        if (it && Array.isArray(bars) && bars.length >= 2) {
          drawSparkline(canvas, bars, { prevClose: it.prevClose, changePct: it.chgPct, decimals: it.decimals, tz: it.tz });
        }
      }
    }
  }

  destroy() {
    this.el.remove();
  }
}
