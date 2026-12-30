import { withChartTheme, applyChartCellColors } from '../themes/per-chart.js';
// The chart as the layouts use it: grid modes, regular hours, on-screen options and light mode on top of Chart.
// Every option is off or absent in an old saved chart, and then this draws exactly what Chart draws.
import { Chart } from '../../chart/chart.js';
import { T } from '../../chart/theme.js';
import { hoursBlocked, regularBars, inRegularHours, inGap, verticalMarks } from './hours.js';
import { stopGoal } from './navigate.js';

const LIGHT_PAINT_MS = 250; // light mode: live updates redraw at most 4 times a second
export const AXIS_SPACING = { dense: 0.65, normal: 1, wide: 1.8 };

export class LayoutChart extends Chart {
  // Fields are set on first use: Chart's constructor already loads and draws.
  get regular() { return this.s.hours === 'rth' && !hoursBlocked(this.s.root, this.s.tf); }
  get bars() {
    const all = super.bars;
    if (this.s.hours !== 'rth') return all;
    const n = all.length, c = this._hours;
    if (c && c.all === all && c.n === n && c.first === all[0] && c.last === all[n - 1] && c.root === this.s.root && c.tf === this.s.tf) return c.bars;
    const bars = this.regular ? regularBars(all, this.tfms, this.s.root) : all;
    this._hours = { all, n, first: all[0], last: all[n - 1], root: this.s.root, tf: this.s.tf, bars };
    return bars;
  }
  setHours(mode) {
    if ((this.s.hours || 'eth') === mode) return;
    const live = this.lastInView(), edge = this.ro != null && this.bars.length ? this.timeAtX(this.plotW) : null;
    this.s.hours = mode; this._hours = null; this._lastBar = this.bars.at(-1)?.t;
    if (!live && edge != null && this.bars.length) this.ro = this.idxAtTime(edge) - this.bars.length;
    this.inds.recompute(); this.setOpt('hours', mode);
  }
  onReset() { this._hours = null; this._lastBar = this.bars.at(-1)?.t; super.onReset(); }
  onLive(appended) {
    const bars = this.bars, before = this._lastBar;
    this._lastBar = bars.at(-1)?.t;
    if (this.regular && appended !== true) { // count only the candles this chart shows
      appended = 0; for (let i = bars.length - 1; i >= 0 && bars[i].t > before; i--) appended++;
    }
    super.onLive(appended);
  }
  // Overnight trades have no candle on a regular-hours chart, so their bubbles are left out. drawMain asks for the
  // bubbles setting right before it draws them, and the last-price line comes right after.
  studyVis(id) { if (id === 'bubbles' && this._painting) this._skipGaps = this.regular; return super.studyVis(id); }
  xAtTime(t) { return this._skipGaps && inGap(this.bars, t, this.tfms) ? NaN : super.xAtTime(t); }
  drawMain() { this._painting = true; try { super.drawMain(); } finally { this._painting = this._skipGaps = false; } }
  drawLastLine(ctx, p) { this._skipGaps = false; if (this.s.lastLine !== false) super.drawLastLine(ctx, p); }

  drawGrid(ctx, p) { // s.grid is the old on/off switch; gridMode says which lines
    const mode = this.s.gridMode || 'h';
    if (mode !== 'v') super.drawGrid(ctx, p);
    if (mode === 'h') return;
    const from = Math.floor(this.idxAtX(0)) - 1, to = Math.ceil(this.idxAtX(this.plotW)), times = [];
    for (let i = from; i <= to; i++) times.push(this.timeAtIdx(i));
    ctx.fillStyle = T.grid;
    for (const k of verticalMarks(times, this.timeStep(), this.app.tz)) ctx.fillRect(Math.round(this.xAt(from + k)), 0, 1, this.plotH);
  }
  drawSessionMarks(ctx, a, b) {
    if (this.s.shadeEth && !this.regular && !hoursBlocked(this.s.root, this.s.tf)) {
      ctx.save(); ctx.fillStyle = T.text2; ctx.globalAlpha = 0.08;
      const edge = i => this.xAt(i) - this.spacing / 2;
      for (let i = a, run = -1; i <= b + 1; i++) {
        const out = i <= b && !inRegularHours(this.bars[i].t, this.tfms, this.s.root);
        if (out && run < 0) run = i;
        if (!out && run >= 0) { ctx.fillRect(edge(run), 0, edge(i) - edge(run), this.plotH); run = -1; }
      }
      ctx.restore();
    }
    if (this.s.sessionBreaks !== false) super.drawSessionMarks(ctx, a, b);
  }
  niceStep(range, px, minPx, tick) { return super.niceStep(range, px, minPx * (AXIS_SPACING[this.s.axisSpacing] || 1), tick); }

  // 'view' tells the time sync that the shown range moved
  clampView() {
    super.clampView();
    const key = `${this.ro?.toFixed(3)}|${this.spacing.toFixed(3)}|${this.plotW}`;
    if (key !== this._view) { this._view = key; this.emit('view'); }
  }
  bindInput() {
    super.bindInput();
    const touch = () => { this._touched = performance.now(); };
    this.over.addEventListener('pointermove', e => { if (e.buttons) touch(); });
    for (const type of ['pointerdown', 'wheel']) this.over.addEventListener(type, () => { touch(); stopGoal(this); this.emit('touch'); }, { passive: true });
  }

  get light() { return !!this.app.state.lightMode; }
  resize() {
    this._painted = 0;
    super.resize();
    if (!this.light || this.dpr <= 1) return;
    this.dpr = 1;
    for (const c of [this.main, this.over]) { c.width = this.W; c.height = this.H; }
    this.dirtyMain = this.dirtyOver = true; this._painted = 0; this.frame();
  }
  frame() {
    const palette = this.s?.colors ? JSON.stringify([T.name, this.s.colors]) : '';
    if (palette !== this._palette) {
      applyChartCellColors(this.el, this.s?.colors);
      this._palette = palette;
    }
    if (!this.light || !this.dirtyMain) return withChartTheme(this.s?.colors, () => super.frame());
    const now = performance.now(), wait = LIGHT_PAINT_MS - (now - (this._painted || 0));
    if (this._painted && wait > 0 && (this._touched == null || now - this._touched > 400)) {
      this.dirtyMain = false; withChartTheme(this.s?.colors, () => super.frame()); this.dirtyMain = true; // the crosshair stays quick
      this._lightTimer ||= setTimeout(() => { this._lightTimer = 0; this.invalidateOverlay(); }, wait);
      return;
    }
    this._painted = now; withChartTheme(this.s?.colors, () => super.frame());
  }
  destroy() { clearTimeout(this._lightTimer); stopGoal(this); super.destroy(); }
}

// The panes' own buttons follow the chart's on-screen settings.
export function applyScreenOptions(ch) {
  ch.el.classList.toggle('no-legend', ch.s.hideLegend === true);
  ch.el.classList.toggle('no-nav', ch.s.hideNav === true);
  ch.el.classList.toggle('no-axis-buttons', ch.s.hideAxisButtons === true);
}
