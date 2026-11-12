import { T } from './theme.js';
// DOM legend over the chart (spec §7): symbol row with chips and hover actions, OHLC + change, volume,
// a collapsible indicator group, and per-pane legends for pane indicators.
import { icon } from '../icons.js';
import { hub } from '../data/hub.js';
import { chartFeedStatus } from '../data/feed-status.js';
import { tfLabel, fmtPrice, fmtVol, fmtSigned, escapeHTML, isDhanSymbol, fmtHM } from '../util.js';
import { STUDY, studyTitle, footprintDisplay } from './studies.js';

const CONT_NAMES = { NQ: 'E-mini Nasdaq-100 Continuous', GC: 'Gold Continuous', NIFTY: 'Nifty 50 Futures' };

export class Legend {
  constructor(ch) {
    this.ch = ch;
    this.el = document.createElement('div');
    this.el.className = 'legend';
    this.panesEl = document.createElement('div');
    this.panesEl.className = 'pane-legends';
    ch.el.append(this.el, this.panesEl);
    this.raf = 0;
    this.el.addEventListener('click', e => this.onClick(e));
    this.panesEl.addEventListener('click', e => this.onClick(e));
  }
  destroy() { this.el.remove(); this.panesEl.remove(); }

  liveState() {
    return chartFeedStatus(this.ch, hub);
  }
  indRow(ind) {
    const def = ind.def;
    const names = def.titleInputs || (def.inputs || []).filter(i => i.type === 'number' || i.type === 'source').slice(0, 2).map(i => i.name);
    const args = names.map(nm => ind.inputs[nm]).filter(v => v != null && v !== '').join(', ');
    return `<div class="lg-ind${ind.visible ? '' : ' off'}" data-uid="${ind.uid}">
      <button class="lg-ind-name" data-act="cfg" aria-label="${escapeHTML(def.title)} settings">${escapeHTML(def.shortTitle || def.title)}${args ? ' <span class="lg-ind-args">(' + escapeHTML(args) + ')</span>' : ''}</button>
      <span class="lg-ind-vals"></span>
      <span class="lg-ind-btns">
        <button data-act="vis" aria-label="${ind.visible ? 'Hide' : 'Show'}" data-tip="${ind.visible ? 'Hide' : 'Show'}">${icon(ind.visible ? 'eye' : 'eye-off', 12, 1.8)}</button>
        <button data-act="cfg" aria-label="Settings" data-tip="Settings">${icon('settings-2', 12, 1.8)}</button>
        <button data-act="del" aria-label="Remove" data-tip="Remove">${icon('x', 12, 1.8)}</button>
      </span>
      ${ind.error ? `<span class="lg-ind-err" title="${escapeHTML(ind.error)}">error</span>` : ''}
    </div>`;
  }
  studyArgs(id) {
    const o = this.ch.studyIn(id);
    if (id === 'footprint') return o.mode;
    if (id === 'heatmap') return '×' + o.sensitivity;
    if (id === 'svp' || id === 'vvp' || id === 'dsp') return o.va + '%';
    if (id === 'bubbles') return 'min ' + this.ch.studyIn('bubbles').min;
    if (id === 'dprof') return o.range;
    if (id === 'cvd') return o.style;
    return '';
  }
  studyRow(id) {
    const st = STUDY[id], hidden = !!(this.ch.s.studyHidden && this.ch.s.studyHidden[id]);
    const args = this.studyArgs(id);
    return `<div class="lg-ind${hidden ? ' off' : ''}" data-sid="${id}">
      <button class="lg-ind-name" data-act="cfg" aria-label="${escapeHTML(studyTitle(st, this.ch.s.root))} settings">${escapeHTML(studyTitle(st, this.ch.s.root))}${args ? ' <span class="lg-ind-args">(' + escapeHTML(args) + ')</span>' : ''}</button>
      <span class="lg-ind-vals"></span>
      <span class="lg-ind-btns">
        <button data-act="vis" aria-label="${hidden ? 'Show' : 'Hide'}" data-tip="${hidden ? 'Show' : 'Hide'}">${icon(hidden ? 'eye-off' : 'eye', 12, 1.8)}</button>
        <button data-act="cfg" aria-label="Settings" data-tip="Settings">${icon('settings-2', 12, 1.8)}</button>
        <button data-act="del" aria-label="Remove" data-tip="Remove">${icon('x', 12, 1.8)}</button>
      </span></div>`;
  }
  render() {
    const ch = this.ch, s = ch.s;
    const meta = hub.meta(s.root) || ch.sym.meta;
    const name = CONT_NAMES[s.root] || meta.name || s.root;
    const overlays = ch.inds.list.filter(x => x.def.position !== 'pane');
    const studies = ch.activeStudies().filter(id => STUDY[id].position !== 'pane');
    const nInd = overlays.length + studies.length;
    const stock = meta.kind === 'EQ' || meta.kind === 'FUT';
    const isIndex = meta.kind === 'INDEX' || meta.volumeAvailable === false;
    const future = !stock && !isIndex;
    const fpOn = s.type === 'footprint' && !s.studyHidden?.footprint && !ch.inds.hidesPrice();
    const fp = fpOn ? footprintDisplay(s, ch.footprintView(), ch._fpHint) : null;
    const live = this.liveState();
    const collapsed = !!s.legendCollapsed, indsOpen = s.legendInds === true; // indicator list starts collapsed
    this.el.innerHTML = `
      <div class="lg-title">
        <span class="lg-sym">${escapeHTML(s.root === 'NIFTY_SPOT' ? 'NIFTY' : s.root)}${future ? '<span class="lg-sym-sub">1!</span>' : ''}</span>
        <span class="lg-name">${escapeHTML(name)}</span>
        <span class="lg-exch" title="${escapeHTML(meta.exchange || 'CME')}">${escapeHTML((meta.exchange || 'CME').slice(0, 1))}</span>
        <span class="lg-div"></span>
        <button class="lg-tf" data-act="tf" aria-label="Interval">${tfLabel(s.tf)}${icon('chevron-down', 12, 2)}</button>
        <span class="chip lg-live ${live.cls}" data-tip="${escapeHTML(live.detail || (meta.provider === 'Dhan' ? 'Dhan quotes and aggregated MBP depth' : live.cls === 'on' ? 'Live CME data from the Rithmic MBO recorder' : 'Data feed status'))}"><i></i>${live.text}</span>
        ${stock || isIndex ? '' : `<span class="chip lg-contract" data-tip="Front contract">${escapeHTML(meta.symbol || s.root)}</span>`}
        ${s.root === 'NIFTY' ? `<span class="chip" data-tip="Volumes are raw quantity divided by 10, matching the reference's manual divisor; these are not tradable lots (${meta.lotSize} units per lot). Price rows default to 25 ticks (₹2.50). Footprint, delta and CVD use an estimated tick-rule allocation of received quote-volume increments. Capture gaps and earlier OHLCV contain no recovered flow. Exact GoCharting equality is not verified.">Dhan · qty ÷10 · tick estimate</span>` : ''}
        ${fp ? `<span class="chip lg-fp" data-tip="${escapeHTML(fp.tip)}"><i></i><span class="lg-fp-label">${escapeHTML(fp.text)}</span>${s.studyInputs?.footprint?.zoomBehavior === 'Always footprint' ? `<span class="lg-fp-hint${fp.hint ? '' : ' hidden'}">· Zoom in for numbers</span>` : ''}</span>` : ''}
        <span class="lg-acts">
          <button data-act="addind" aria-label="Add indicator" data-tip="Add indicator">${icon('list-plus', 14, 2)}</button>
          <button data-act="pin" class="${s.legendPinned ? 'on' : ''}" aria-label="Pin values to the last bar" data-tip="Pin values to the last bar">${icon('pin', 14, 2)}</button>
          <button data-act="fold" aria-label="${collapsed ? 'Expand' : 'Collapse'} legend" data-tip="${collapsed ? 'Expand' : 'Collapse'} legend">${icon('unfold-vertical', 14, 2)}</button>
        </span>
      </div>
      ${isIndex ? '<div class="lg-stock-source">Dhan · Index</div>' : ''}
      ${stock ? `<div class="lg-stock-source">Dhan · MBP · ${meta.kind === 'EQ' ? 'shares' : `lots (${meta.lotSize} shares)`} · Order flow: estimated (quote) · <span class="lg-dhan-depth"></span> · <span class="lg-capture"></span></div>` : ''}
      <div class="lg-rows${collapsed ? ' hidden' : ''}">
        <div class="lg-row lg-ohlc"></div>
        <div class="lg-row lg-vol"></div>
        ${nInd ? `<button class="lg-grp" data-act="grp" aria-expanded="${indsOpen}">${nInd} indicator${nInd > 1 ? 's' : ''} <i></i>${icon(indsOpen ? 'chevron-down' : 'chevron-right', 12, 2)}</button>
          <div class="lg-inds${indsOpen ? '' : ' hidden'}">${studies.map(id => this.studyRow(id)).join('')}${overlays.map(x => this.indRow(x)).join('')}</div>` : ''}
      </div>`;
    this.panesEl.innerHTML = ch.panes.filter(p => p.kind === 'ind' || p.kind === 'cvd').map(p => `<div class="pane-legend" style="top:${p.top + 4}px">${p.kind === 'cvd' ? this.studyRow('cvd') : this.indRow(p.ind)}</div>`).join('');
    this.ohlcEl = this.el.querySelector('.lg-ohlc');
    this.volEl = this.el.querySelector('.lg-vol');
    this.update();
    if (this.ch.s.type === 'footprint') this.ch.invalidate(); // the footprint keeps its cells below the legend
  }
  updateThrottled() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.update(); });
  }
  update() {
    const ch = this.ch;
    if (!this.ohlcEl) return;
    const fpChip = this.el.querySelector('.lg-fp');
    if (fpChip) {
      const display = footprintDisplay(ch.s, ch.footprintView(), ch._fpHint);
      fpChip.dataset.tip = display.tip;
      const label = fpChip.querySelector('.lg-fp-label');
      if (label) label.textContent = display.text;
      const hint = fpChip.querySelector('.lg-fp-hint');
      if (hint) hint.classList.toggle('hidden', !display.hint);
    }
    const live = this.liveState();
    const chip = this.el.querySelector('.lg-live');
    if (chip) {
      chip.dataset.tip = live.detail || 'Data feed status';
      if (!chip.classList.contains(live.cls) || chip.textContent.trim() !== live.text) {
        chip.className = 'chip lg-live ' + live.cls;
        chip.innerHTML = '<i></i>' + escapeHTML(live.text);
      }
    }
    const bars = ch.bars;
    const statuses = hub.status?.symbols;
    const ds = hub.watchlist.get(ch.s.root) || (Array.isArray(statuses) ? statuses : Object.values(statuses || {})).find(s => s.symbol === ch.sym.meta.symbol);
    const depth = this.el.querySelector('.lg-dhan-depth');
    if (depth) { const levels = ch.sym.book?.depthLevels || ds?.depthLevels || (ch.s.root === 'NIFTY' ? 200 : 5); depth.textContent = `Depth ${levels}${levels === 5 ? ' (quote)' : ''}`; }
    const capture = this.el.querySelector('.lg-capture');
    if (capture) capture.textContent = ds?.recordingStartedAt ? `CVD captured since ${fmtHM(ds.recordingStartedAt, 'Asia/Kolkata')} IST` : 'CVD capture unavailable';

    if (!bars.length) { this.ohlcEl.innerHTML = '<span>Waiting for data…</span>'; this.volEl.innerHTML = ''; return; }
    const i = ch.s.legendPinned ? bars.length - 1 : ch.hoverBar();
    const b = bars[i]; if (!b) return;
    const d = ch.decimals;
    const prev = i > 0 ? bars[i - 1].c : b.o;
    const chg = b.c - prev, pct = prev ? chg / prev * 100 : 0;
    const cls = chg >= 0 ? 'up' : 'down';
    this.ohlcEl.innerHTML = `<span>O</span><b>${fmtPrice(b.o, d)}</b><span>H</span><b>${fmtPrice(b.h, d)}</b><span>L</span><b>${fmtPrice(b.l, d)}</b><span>C</span><b>${fmtPrice(b.c, d)}</b><b class="${cls}">${fmtSigned(chg, d)} (${fmtSigned(pct, 2)}%)</b>`;
    const delta = b.bv - b.sv;
    this.volEl.innerHTML = ch.sym.meta.kind === 'INDEX' || ch.sym.meta.volumeAvailable === false ? '' : `<span>Vol${ch.s.root === 'NIFTY' ? ' ÷10' : ''}</span><b>${fmtVol(b.v)}</b><span>Δ${isDhanSymbol(ch.s.root) ? ' est.' : ''}</span><b class="${delta >= 0 ? 'up' : 'down'}">${b.flowCoverage === 'unavailable' ? '—' : (delta > 0 ? '+' : '') + fmtVol(delta)}</b>${b.flowCoverage === 'unavailable' ? '<span>Historical OHLCV · no recorded flow</span>' : b.flowCoverage === 'partial' ? '<span>Partial flow coverage</span>' : ''}`;
    for (const row of this.el.querySelectorAll('.lg-ind[data-uid]')) this.fillInd(row, i);
    for (const row of this.panesEl.querySelectorAll('.lg-ind[data-uid]')) this.fillInd(row, i);
    const cv = this.panesEl.querySelector('[data-sid=cvd] .lg-ind-vals');
    const lvn = this.el.querySelector('[data-sid=lvn] .lg-ind-vals');
    if (lvn) lvn.textContent = ch.lvnLayer?.label() || '';
    const svp = this.el.querySelector('[data-sid=svp] .lg-ind-vals');
    if (svp) {
      const p = ch.sessionProfile;
      svp.textContent = p?.status === 'ready' ? `${p.range.mode} · ${p.profile.developing ? 'developing' : 'recorded'}` : p?.label() || '';
    }
    if (cv && b.cvd != null) cv.innerHTML = `<b style="color:${b.cvd >= b.cvo ? T.up : T.down}">${fmtVol(b.cvd)}</b>`;
  }
  fillInd(row, i) {
    const ind = this.ch.inds.list.find(x => x.uid === +row.dataset.uid);
    const vEl = row.querySelector('.lg-ind-vals');
    if (!ind || !vEl) return;
    const vals = this.ch.inds.valuesAt(ind, i);
    vEl.innerHTML = vals.filter(v => v.v != null && isFinite(v.v)).slice(0, 4).map(v => `<b style="color:${v.color}">${fmtNum(v.v, this.ch.decimals)}</b>`).join('') + (ind.result?.status ? `<span title="${escapeHTML(ind.result.status)}">${escapeHTML(ind.result.status)}</span>` : '');
  }
  onClick(e) {
    const btn = e.target.closest('[data-act]'); if (!btn) return;
    const ch = this.ch, s = ch.s;
    const act = btn.dataset.act;
    if (act === 'tf') return ch.app.openTfMenu(btn, ch);
    if (act === 'addind') { ch.app.setActive(ch); return ch.app.openIndicatorsDialog(); }
    if (act === 'pin') { s.legendPinned = !s.legendPinned; ch.emit('settings'); return this.render(); }
    if (act === 'fold') { s.legendCollapsed = !s.legendCollapsed; ch.emit('settings'); return this.render(); }
    if (act === 'grp') { s.legendInds = s.legendInds !== true; ch.emit('settings'); return this.render(); }
    const row = btn.closest('.lg-ind');
    if (row && row.dataset.sid) {
      const id = row.dataset.sid;
      if (act === 'vis') ch.toggleStudyHidden(id);
      if (act === 'del') { ch.setStudy(id, false); ch.app.renderTicker(); }
      if (act === 'cfg') ch.app.openStudySettings(ch, id);
      return;
    }
    if (!row) return;
    const uid = +row.dataset.uid;
    if (act === 'vis') ch.inds.toggle(uid);
    if (act === 'del') { ch.inds.remove(uid); ch.app.renderTicker(); }
    if (act === 'cfg') ch.app.openIndicatorSettings(ch, ch.inds.list.find(x => x.uid === uid));
  }
}
function fmtNum(v, d) {
  const a = Math.abs(v);
  if (a >= 1e5) return fmtVol(v);
  if (a >= 1000) return v.toFixed(d);
  if (a >= 1) return v.toFixed(2);
  return v.toFixed(4);
}
