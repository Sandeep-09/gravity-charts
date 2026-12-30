// Interactive Canvas 2D Market Heatmap (squarified treemap, optional sector grouping,
// hover tooltip, full keyboard navigation, light/dark theme tokens).
import { T, font, isLightTheme } from '../../chart/theme.js';
import { escapeHTML, fmtPrice, fmtVol } from '../../util.js';
import {
  evaluateMeasureSupport,
  formatChangePct,
  formatCompactCurrency,
  hasSectorMap,
  kindLabel,
  resolveMeasureValue,
} from './model.js';
import { computePeriodReturn, PERIOD_MAP } from './periods.js';
import {
  changeTileColors,
  hitTestTreemap,
  layoutGroupedTreemap,
  navigateTreemap,
} from './treemap.js';

const SCOPES = [
  { id: 'ALL', label: 'All symbols' },
  { id: 'EQ', label: 'NSE F&O stocks' },
  { id: 'FUT', label: 'Futures' },
  { id: 'INDEX', label: 'Indices' },
];
const SCALE_CAPS = [2, 3, 5];

function truncateText(ctx, text, maxW) {
  if (maxW <= 4) return '';
  if (ctx.measureText(text).width <= maxW) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid) + '…').width <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? text.slice(0, lo) + '…' : '';
}

function formatMeasureReadout(tile, measureId) {
  const item = tile.item;
  if (measureId === 'equal') return 'Equal weight';
  if (measureId === 'volume') return `${fmtVol(item.dayVolume)} ${item.quantityUnit || ''}`.trim();
  if (measureId === 'estValue') return `${formatCompactCurrency(item.estValue, item.exchange)}${item.estValueIsEstimate ? ' (est.)' : ''}`;
  if (measureId === 'absChange') return formatChangePct(tile.chgPct, tile.chgEstimate);
  if (measureId === 'absDelta') return `${item.dayDelta > 0 ? '+' : ''}${fmtVol(item.dayDelta)}${item.flowEstimate ? ' (est.)' : ''}`;
  return fmtVol(tile.value);
}

/**
 * Pure helper to build heatmap toolbar HTML (also unit-testable without a browser).
 */
export function renderHeatmapControlsHTML({
  scope = 'ALL',
  measure = 'volume',
  measures = [],
  grouped = false,
  sectorsAvailable = false,
  scaleCap = 3,
  includedCount = 0,
  omitted = [],
  periodId = 'session',
}) {
  const activeMeasure = measures.find(m => m.id === measure) || measures[0];
  const scaleSteps = [-scaleCap, -scaleCap / 2, 0, scaleCap / 2, scaleCap];
  const swatches = scaleSteps.map(v => {
    const c = changeTileColors(v, { scaleCap });
    const lbl = v === 0 ? '0%' : `${v > 0 ? '+' : ''}${v}%`;
    return `<span class="mkt-swatch" style="background:${c.fill};color:${c.text}" title="Change ${lbl}">${lbl}</span>`;
  }).join('');

  const sectorTitle = sectorsAvailable
    ? 'Group tiles by supplied sector map'
    : 'No sector map supplied; tiles remain ungrouped';

  const measureOptions = measures.map(m => {
    const label = m.label + (m.estimate ? ' (estimate)' : '');
    const disabled = !m.supported ? ' disabled' : '';
    const title = !m.supported && m.reason ? ` title="${escapeHTML(m.reason)}"` : '';
    return `<option value="${escapeHTML(m.id)}"${m.id === measure ? ' selected' : ''}${disabled}${title}>${escapeHTML(label)}${!m.supported ? ' — unavailable' : ''}</option>`;
  }).join('');

  const scopeBtns = SCOPES.map(s => `<button type="button" class="mkt-chip${scope === s.id ? ' on' : ''}" data-hm-scope="${s.id}" aria-pressed="${scope === s.id}">${escapeHTML(s.label)}</button>`).join('');
  const capBtns = SCALE_CAPS.map(c => `<button type="button" class="mkt-chip${scaleCap === c ? ' on' : ''}" data-hm-cap="${c}" aria-pressed="${scaleCap === c}">±${c}%</button>`).join('');
  const periodLabel = PERIOD_MAP[periodId]?.longLabel || 'Session';

  const omittedNote = omitted.length
    ? `<span class="mkt-omitted">${omitted.length} omitted (${escapeHTML(omitted.slice(0, 3).map(o => o.item.displaySymbol).join(', '))}${omitted.length > 3 ? '…' : ''} — ${escapeHTML(omitted[0].reason)}). Switch size to |Change %| or Equal weight to include.</span>`
    : '';

  return `<div class="mkt-toolbar" role="toolbar" aria-label="Heatmap controls">
    <div class="mkt-grp" role="group" aria-label="Universe scope">${scopeBtns}</div>
    <label class="mkt-field">
      <span>Size by</span>
      <select data-hm-measure aria-label="Tile sizing measure">${measureOptions}</select>
    </label>
    <button type="button" class="mkt-chip${grouped && sectorsAvailable ? ' on' : ''}" data-hm-group="1" aria-pressed="${grouped && sectorsAvailable}"${sectorsAvailable ? '' : ' disabled aria-disabled="true"'} title="${escapeHTML(sectorTitle)}">
      Group by sector${sectorsAvailable ? '' : ' (no map)'}
    </button>
    <div class="mkt-grp mkt-caps" role="group" aria-label="Color scale cap"><span class="mkt-lbl">Scale</span>${capBtns}</div>
    <div class="mkt-legend" aria-label="Color legend for ${escapeHTML(periodLabel)}">${swatches}</div>
  </div>
  <div class="mkt-hm-meta">
    <span>Showing <b>${includedCount}</b> tile${includedCount === 1 ? '' : 's'} · Colour: <b>${escapeHTML(periodLabel)}</b> · Size: <b>${escapeHTML(activeMeasure?.label || measure)}</b>${activeMeasure?.estimate ? ' <em class="mkt-est-tag">estimate</em>' : ''} · ${grouped && sectorsAvailable ? 'Grouped by supplied sector map' : 'Ungrouped (no sector map applied)'}</span>
    ${omittedNote}
  </div>`;
}

export class HeatmapView {
  constructor(host, callbacks = {}) {
    this.host = host;
    this.callbacks = callbacks;
    this.el = document.createElement('div');
    this.el.className = 'mkt-heatmap';
    this.el.innerHTML = `<div class="mkt-hm-head"></div>
      <div class="mkt-hm-stage">
        <canvas class="mkt-hm-canvas" tabindex="0" role="region" aria-label="Market heatmap treemap. Use arrow keys to move between tiles and Enter to open a symbol."></canvas>
        <div class="mkt-hm-empty hidden" role="status"></div>
        <div class="mkt-tooltip hidden" role="tooltip"></div>
        <div class="sr-only mkt-hm-live" aria-live="polite"></div>
      </div>`;
    host.append(this.el);

    this.headEl = this.el.querySelector('.mkt-hm-head');
    this.stageEl = this.el.querySelector('.mkt-hm-stage');
    this.canvas = this.el.querySelector('.mkt-hm-canvas');
    this.ctx = this.canvas.getContext('2d');
    this.emptyEl = this.el.querySelector('.mkt-hm-empty');
    this.tipEl = this.el.querySelector('.mkt-tooltip');
    this.liveEl = this.el.querySelector('.mkt-hm-live');

    this.W = 0; this.H = 0; this.dpr = 1;
    this.layout = { grouped: false, groups: [], tiles: [] };
    this.hoverId = null;
    this.focusId = null;
    this.state = null;
    this._headHtml = '';

    this.bindEvents();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.stageEl);
  }

  bindEvents() {
    this.headEl.addEventListener('click', e => {
      const btn = e.target.closest('button');
      if (!btn || btn.disabled) return;
      if (btn.dataset.hmScope) this.callbacks.onChange?.({ scope: btn.dataset.hmScope });
      else if (btn.dataset.hmCap) this.callbacks.onChange?.({ scaleCap: +btn.dataset.hmCap });
      else if (btn.dataset.hmGroup) this.callbacks.onChange?.({ grouped: !this.state?.grouped });
    });
    this.headEl.addEventListener('change', e => {
      if (e.target.matches('[data-hm-measure]')) this.callbacks.onChange?.({ measure: e.target.value });
    });

    this.canvas.addEventListener('pointermove', e => {
      const rect = this.canvas.getBoundingClientRect();
      const px = e.clientX - rect.left, py = e.clientY - rect.top;
      const hit = hitTestTreemap(this.layout.tiles, px, py);
      const nextId = hit ? hit.id : null;
      if (nextId !== this.hoverId) {
        this.hoverId = nextId;
        this.canvas.style.cursor = hit ? 'pointer' : 'default';
        this.paint();
      }
      if (hit) this.showTooltip(hit, px, py);
      else this.hideTooltip();
    });

    this.canvas.addEventListener('pointerleave', () => {
      if (this.hoverId != null) { this.hoverId = null; this.paint(); }
      this.hideTooltip();
    });

    this.canvas.addEventListener('click', e => {
      const rect = this.canvas.getBoundingClientRect();
      const hit = hitTestTreemap(this.layout.tiles, e.clientX - rect.left, e.clientY - rect.top);
      if (!hit) return;
      this.focusId = hit.id;
      if (e.shiftKey && this.callbacks.onOpenChart) this.callbacks.onOpenChart(hit.id, true);
      else this.callbacks.onSelectSymbol?.(hit.id);
    });

    this.canvas.addEventListener('focus', () => {
      if (!this.focusId && this.layout.tiles.length) {
        this.focusId = this.layout.tiles[0].id;
        this.announceTile(this.layout.tiles[0]);
        this.paint();
      }
    });

    this.canvas.addEventListener('blur', () => {
      if (this.focusId != null) { this.focusId = null; this.paint(); }
    });

    this.canvas.addEventListener('keydown', e => {
      const tiles = this.layout.tiles;
      if (!tiles.length) return;
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
        e.preventDefault();
        const next = navigateTreemap(tiles, this.focusId, e.key);
        if (next) {
          this.focusId = next.id;
          this.announceTile(next);
          this.showTooltip(next, next.x + next.w / 2, next.y + next.h / 2);
          this.paint();
        }
      } else if (e.key === 'Enter' || e.key === ' ') {
        const cur = tiles.find(t => t.id === this.focusId) || tiles[0];
        if (cur) {
          e.preventDefault();
          if (e.shiftKey && this.callbacks.onOpenChart) this.callbacks.onOpenChart(cur.id, true);
          else this.callbacks.onSelectSymbol?.(cur.id);
        }
      } else if (e.key === 'Escape') {
        this.hideTooltip();
      }
    });
  }

  announceTile(tile) {
    const it = tile.item;
    this.liveEl.textContent = `${it.displaySymbol} ${it.name}, ${fmtPrice(it.last, it.decimals)}, ${formatChangePct(tile.chgPct, tile.chgEstimate)}, ${formatMeasureReadout(tile, this.state?.measure || 'volume')}`;
  }

  resize() {
    const r = this.stageEl.getBoundingClientRect();
    const w = Math.floor(r.width), h = Math.floor(r.height);
    if (w === this.W && h === this.H) return;
    this.W = w; this.H = h;
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(w * this.dpr));
    this.canvas.height = Math.max(1, Math.round(h * this.dpr));
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = h + 'px';
    if (this.state) this.recomputeAndPaint();
  }

  render(state) {
    this.state = state;
    const { items = [], periodId = 'session', barsById = null, sectorMap = null, scope = 'ALL', measure = 'volume', grouped = false, scaleCap = 3 } = state;

    const scoped = scope === 'ALL' ? items : items.filter(it => it.kind === scope);
    const measures = evaluateMeasureSupport(scoped, periodId, barsById);
    const effectiveMeasure = measures.find(m => m.id === measure && m.supported)?.id
      || measures.find(m => m.supported)?.id
      || 'equal';
    this.effectiveMeasure = effectiveMeasure;

    const included = [];
    const omitted = [];
    for (const item of scoped) {
      const bars = barsById?.get ? barsById.get(item.id) : barsById?.[item.id];
      const m = resolveMeasureValue(item, effectiveMeasure, periodId, bars);
      const ret = computePeriodReturn(item, periodId, bars);
      if (m.value != null && m.value > 0) {
        included.push({
          id: item.id,
          value: m.value,
          measureEstimate: m.estimate,
          chgPct: ret.value,
          chgEstimate: ret.estimate,
          sector: item.sector,
          item,
        });
      } else {
        omitted.push({ item, reason: m.reason || 'Unavailable' });
      }
    }

    const sectorsAvailable = hasSectorMap(sectorMap) && scoped.some(it => Boolean(it.sector));
    this.included = included;
    this.sectorsAvailable = sectorsAvailable;

    const headHtml = renderHeatmapControlsHTML({
      scope,
      measure: effectiveMeasure,
      measures,
      grouped: grouped && sectorsAvailable,
      sectorsAvailable,
      scaleCap,
      includedCount: included.length,
      omitted,
      periodId,
    });
    if (headHtml !== this._headHtml) {
      const active = typeof document !== 'undefined' && this.headEl.contains(document.activeElement) ? document.activeElement : null;
      const focusKey = active?.dataset?.hmScope ? `[data-hm-scope="${active.dataset.hmScope}"]`
        : active?.dataset?.hmCap ? `[data-hm-cap="${active.dataset.hmCap}"]`
          : active?.dataset?.hmGroup ? '[data-hm-group]'
            : active?.matches?.('[data-hm-measure]') ? '[data-hm-measure]' : null;
      this._headHtml = headHtml;
      this.headEl.innerHTML = headHtml;
      if (focusKey) this.headEl.querySelector(focusKey)?.focus();
    }

    if (!included.length) {
      this.layout = { grouped: false, groups: [], tiles: [] };
      this.emptyEl.classList.remove('hidden');
      this.emptyEl.innerHTML = `<strong>No tiles to display</strong><span>${escapeHTML(scoped.length ? 'No symbols in this scope have a positive value for the chosen measure. Try switching to Equal weight.' : 'Waiting for symbols from the feed.')}</span>`;
      this.hideTooltip();
    } else {
      this.emptyEl.classList.add('hidden');
    }

    this.recomputeAndPaint();
  }

  recomputeAndPaint() {
    if (!this.W || !this.H) {
      const r = this.stageEl.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) { this.resize(); return; }
      return;
    }
    const useGrouped = Boolean(this.state?.grouped && this.sectorsAvailable);
    this.layout = layoutGroupedTreemap(this.included || [], { x: 2, y: 2, width: Math.max(0, this.W - 4), height: Math.max(0, this.H - 4) }, {
      grouped: useGrouped,
      headerHeight: 22,
      groupPadding: 3,
    });
    this.paint();
  }

  paint() {
    const x = this.ctx;
    if (!x || !this.W || !this.H) return;
    x.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    x.fillStyle = T.bg;
    x.fillRect(0, 0, this.W, this.H);

    const scaleCap = this.state?.scaleCap || 3;
    const measureId = this.effectiveMeasure || this.state?.measure || 'volume';
    const light = isLightTheme();

    // Sector group containers & headers (only when grouped by supplied sector map)
    if (this.layout.grouped) {
      for (const g of this.layout.groups) {
        x.fillStyle = light ? T.timeHover : T.tooltip || '#18191d';
        x.fillRect(g.x + 1, g.y + 1, Math.max(0, g.w - 2), Math.max(0, g.h - 2));
        x.strokeStyle = T.border;
        x.lineWidth = 1;
        x.strokeRect(g.x + 1.5, g.y + 1.5, Math.max(0, g.w - 3), Math.max(0, g.h - 3));
        if (g.headerH > 0) {
          x.font = font(11, 600);
          x.fillStyle = T.text;
          x.textAlign = 'left';
          x.textBaseline = 'middle';
          const hdrText = truncateText(x, `${g.name} (${g.count})`, g.w - 14);
          if (hdrText) x.fillText(hdrText, g.x + 7, g.y + g.pad + g.headerH / 2);
        }
      }
    }

    // Individual symbol tiles
    for (const tile of this.layout.tiles) {
      const gap = 1;
      const tx = tile.x + gap, ty = tile.y + gap;
      const tw = Math.max(0, tile.w - gap * 2), th = Math.max(0, tile.h - gap * 2);
      if (tw < 1 || th < 1) continue;

      const c = changeTileColors(tile.chgPct, { scaleCap, theme: T });
      x.fillStyle = c.fill;
      x.fillRect(tx, ty, tw, th);

      const isHover = tile.id === this.hoverId;
      const isFocus = tile.id === this.focusId;
      if (isHover || isFocus) {
        x.strokeStyle = isFocus ? T.accent : c.text;
        x.lineWidth = isFocus ? 2 : 1.5;
        x.strokeRect(tx + 1, ty + 1, Math.max(0, tw - 2), Math.max(0, th - 2));
      }

      if (tw < 28 || th < 18) continue;

      const it = tile.item;
      const symText = it.displaySymbol;
      const pctText = formatChangePct(tile.chgPct, tile.chgEstimate);
      const cx = tx + tw / 2;
      const cy = ty + th / 2;
      x.textAlign = 'center';
      x.textBaseline = 'middle';

      if (tw >= 92 && th >= 64) {
        const symSize = Math.min(18, Math.max(12, Math.floor(Math.min(tw / 6.5, th / 4.2))));
        x.font = font(symSize, 700);
        x.fillStyle = c.text;
        x.fillText(truncateText(x, symText, tw - 10), cx, cy - symSize * 0.78);

        x.font = font(Math.max(11, symSize - 2), 600);
        x.fillText(truncateText(x, pctText, tw - 10), cx, cy + 2);

        x.font = font(10, 500);
        x.fillStyle = c.subtext;
        const sub = `${fmtPrice(it.last, it.decimals)} · ${formatMeasureReadout(tile, measureId)}`;
        x.fillText(truncateText(x, sub, tw - 10), cx, cy + symSize * 0.88 + 4);
      } else if (tw >= 56 && th >= 36) {
        const symSize = Math.min(13, Math.max(10, Math.floor(tw / 6.5)));
        x.font = font(symSize, 700);
        x.fillStyle = c.text;
        x.fillText(truncateText(x, symText, tw - 6), cx, cy - 7);

        x.font = font(10, 600);
        x.fillStyle = c.subtext;
        x.fillText(truncateText(x, pctText, tw - 6), cx, cy + 8);
      } else {
        x.font = font(10, 600);
        x.fillStyle = c.text;
        x.fillText(truncateText(x, symText, tw - 4), cx, cy);
      }
    }
  }

  showTooltip(tile, px, py) {
    const it = tile.item;
    const measureId = this.effectiveMeasure || this.state?.measure || 'volume';
    const pctText = formatChangePct(tile.chgPct, tile.chgEstimate);
    const pctCls = tile.chgPct > 0 ? 'up' : tile.chgPct < 0 ? 'down' : '';
    const rows = [
      ['Last', fmtPrice(it.last, it.decimals)],
      ['Change', `<span class="${pctCls}">${escapeHTML(pctText)}</span>${tile.chgEstimate ? ' <em class="mkt-est-tag">est.</em>' : ''}`],
      ['Size metric', `${escapeHTML(formatMeasureReadout(tile, measureId))} (${(tile.share * 100).toFixed(1)}%)`],
      ['Volume', it.isIndex ? 'Price only (index)' : `${fmtVol(it.dayVolume)} ${escapeHTML(it.quantityUnit || '')}`],
    ];
    if (it.sector) rows.push(['Sector', escapeHTML(it.sector)]);

    this.tipEl.innerHTML = `<div class="mkt-tip-head"><strong>${escapeHTML(it.displaySymbol)}</strong><span>${escapeHTML(it.exchange)} · ${escapeHTML(kindLabel(it.kind))}</span></div>
      <div class="mkt-tip-name">${escapeHTML(it.name)}</div>
      <dl class="mkt-tip-grid">${rows.map(([k, v]) => `<dt>${escapeHTML(k)}</dt><dd class="num">${v}</dd>`).join('')}</dl>
      <div class="mkt-tip-hint">Click for symbol details · Shift+click for chart</div>`;
    this.tipEl.classList.remove('hidden');

    const tw = this.tipEl.offsetWidth || 220, th = this.tipEl.offsetHeight || 130;
    const left = Math.max(8, Math.min(this.W - tw - 8, px + 14 + tw > this.W ? px - tw - 14 : px + 14));
    const top = Math.max(8, Math.min(this.H - th - 8, py + 14 + th > this.H ? py - th - 14 : py + 14));
    this.tipEl.style.left = left + 'px';
    this.tipEl.style.top = top + 'px';
  }

  hideTooltip() {
    this.tipEl.classList.add('hidden');
  }

  destroy() {
    this.ro.disconnect();
    this.el.remove();
  }
}
