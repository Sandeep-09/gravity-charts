// Footprint of one bar beside the chart: the bar under the pointer, a bar kept by clicking it, or else the last bar.
import { fpRows } from '../data/hub.js';
import { hasFootprintRows } from '../chart/adaptive-footprint.js';
import { groupPriceRows } from '../chart/footprint-grid.js';
import { rowImbalance } from '../chart/footprint-imbalance.js';
import { valueArea } from '../chart/orderflow.js';
import { SidePanel, setHTML, emptyState, symbolChip } from './panel-kit.js';
import { fmtCrosshairTime, fmtPrice, fmtSigned, fmtVol, isDhanSymbol, lowerBound, store } from '../util.js';

const ROWS = [1, 2, 4, 5, 10, 20, 25, 50, 100];

/** Rows from high to low, with the same grouping, value area and imbalance rule as the footprint on the chart. */
export function ladder(bar, rowTicks = 1) {
  const rows = groupPriceRows(fpRows(bar), rowTicks), va = valueArea(rows), map = new Map(rows.map(([k, sell, buy]) => [k, [sell, buy]]));
  let buy = 0, sell = 0, max = 0;
  const out = rows.map(([key, s, b]) => {
    buy += b; sell += s; max = Math.max(max, b, s); const im = rowImbalance(map, key, rowTicks);
    return { key, sell: s, buy: b, delta: b - s, poc: key === va.poc, inValue: key >= va.val && key <= va.vah, buyImbalance: im.buy, sellImbalance: im.sell };
  });
  return { rows: out.reverse(), buy, sell, total: buy + sell, delta: buy - sell, max, va };
}
/** Enough ticks per row to keep a bar at about `target` rows. */
export function autoRows(bar, target = 32) {
  const r = fpRows(bar); if (!r.length) return 1; const span = r.at(-1)[0] - r[0][0] + 1; return ROWS.find(g => span / g <= target) || ROWS.at(-1);
}

export class FootprintPanel extends SidePanel {
  constructor(dock) {
    super(dock, 'footprint', 'Bar footprint'); this.rowTicks = store.get('footprintPanelRows', 0);
    this.body.innerHTML = `<div class="fpp-top"><span class="fpp-sym"></span><span class="fpp-which" role="status"></span></div><div class="fpp-bar num"></div>
      <div class="fpp-tools"><button class="sp-btn" data-f="prev" aria-label="Previous bar">‹</button><button class="sp-btn" data-f="next" aria-label="Next bar">›</button><button class="sp-btn" data-f="last">Last bar</button><label>Row <select aria-label="Ticks per row"><option value="0">Auto</option>${ROWS.map(r => `<option value="${r}">${r} ${r === 1 ? 'tick' : 'ticks'}</option>`).join('')}</select></label></div>
      <div class="sp-scroll fpp-list" tabindex="0" role="region" aria-label="Volume at each price"></div><div class="fpp-foot num"></div>`;
    this.$ = s => this.body.querySelector(s);
    const sel = this.$('select'); sel.value = String(ROWS.includes(this.rowTicks) ? this.rowTicks : 0); sel.onchange = () => { this.rowTicks = +sel.value; store.set('footprintPanelRows', this.rowTicks); this.render(); };
    this.body.addEventListener('click', e => { const b = e.target.closest('[data-f]'); if (b) this.move(b.dataset.f); });
    const over = e => { const ch = this.app.active; return ch && e.target === ch.over ? ch : null; };
    const at = (ch, e) => { const x = e.clientX - ch.over.getBoundingClientRect().left; return x <= ch.plotW ? ch.bars[Math.round(ch.idxAtX(x))] : undefined; };
    const on = (type, fn) => { document.addEventListener(type, fn, { capture: true, passive: true }); (this.docOffs ||= []).push(() => document.removeEventListener(type, fn, { capture: true })); };
    on('pointermove', e => { const ch = over(e), t = ch && !e.buttons ? at(ch, e)?.t : undefined; if (t !== this.hover) { this.hover = t; this.schedule(); } });
    on('pointerdown', e => { this.down = over(e) && e.button === 0 ? [e.clientX, e.clientY] : null; });
    on('pointerup', e => {
      const ch = over(e), d = this.down; this.down = null;
      if (!ch || !d || Math.hypot(e.clientX - d[0], e.clientY - d[1]) > 4 || (this.app.tool || 'cursor') !== 'cursor') return; // a drag or a drawing
      const t = at(ch, e)?.t; this.kept = t === this.kept ? undefined : t; this.schedule();
    });
  }
  bind() { this.kept = this.hover = undefined; for (const ev of ['trades', 'price', 'tapeload']) this.offs.push(this.sym.on(ev, () => this.schedule())); if (!this.timer) this.timers.push(this.timer = setInterval(() => this.schedule(), 1000)); }
  /** The bar to show and why. */
  pick() {
    const ch = this.app.active, bars = ch?.s.root === this.root ? ch.bars : []; if (!bars.length) return {};
    const find = t => { const i = t == null ? -1 : lowerBound(bars, t, b => b.t); return bars[i]?.t === t && i >= 0 ? i : -1; };
    let i = find(this.hover); if (i >= 0) return { ch, i, bar: bars[i], why: 'Under the pointer' };
    i = find(this.kept); if (i >= 0) return { ch, i, bar: bars[i], why: 'Selected bar' };
    return { ch, i: bars.length - 1, bar: bars.at(-1), why: 'Last bar' };
  }
  move(where) {
    this.hover = undefined; const { ch, i } = this.pick(); if (!ch) return;
    this.kept = where === 'last' ? undefined : ch.bars[Math.max(0, Math.min(ch.bars.length - 1, i + (where === 'next' ? 1 : -1)))].t; this.render();
  }
  render() {
    const { ch, bar, why, i } = this.pick(); if (this.sym) setHTML(this.$('.fpp-sym'), symbolChip(this.sym));
    this.$('.fpp-which').textContent = why || ''; this.$('[data-f=prev]').disabled = !ch || i === 0; this.$('[data-f=next]').disabled = !ch || i === ch.bars.length - 1;
    if (!bar) { setHTML(this.$('.fpp-bar'), ''); setHTML(this.$('.fpp-foot'), ''); return setHTML(this.$('.fpp-list'), emptyState('No bar yet', 'Open a chart of this symbol.')); }
    const d = ch.decimals; setHTML(this.$('.fpp-bar'), `<b>${fmtCrosshairTime(bar.t, this.app.tz, ch.s.tf)}</b><span>O ${fmtPrice(bar.o, d)} H ${fmtPrice(bar.h, d)} L ${fmtPrice(bar.l, d)} C ${fmtPrice(bar.c, d)}</span>`);
    if (!hasFootprintRows(bar)) {
      setHTML(this.$('.fpp-foot'), ''); const index = this.sym.meta.kind === 'INDEX' || this.sym.meta.volumeAvailable === false;
      return setHTML(this.$('.fpp-list'), emptyState(index ? 'An index has no trades' : 'No trades at price for this bar', index ? 'Open the future or a stock to see its footprint.' : 'Buy and sell volume was not recorded for it.'));
    }
    const step = this.rowTicks || autoRows(bar), f = ladder(bar, step), w = v => (f.max ? Math.round(v / f.max * 100) : 0), cell = (v, side, hit) => `<td class="${side}${hit ? ' imb' : ''}" style="--w:${w(v)}%">${fmtVol(v)}</td>`;
    setHTML(this.$('.fpp-list'), `<table class="fpp-table"><caption class="sr-only">Sell and buy volume at each price</caption><thead><tr><th scope="col">Sell</th><th scope="col">Price</th><th scope="col">Buy</th><th scope="col">Delta</th></tr></thead><tbody>${f.rows.map(r =>
      `<tr class="${r.poc ? 'poc' : ''}${r.inValue ? ' va' : ''}">${cell(r.sell, 'sell', r.sellImbalance)}<th scope="row">${fmtPrice(r.key * ch.tick, d)}${r.poc ? '<span class="sr-only"> most traded</span>' : ''}</th>${cell(r.buy, 'buy', r.buyImbalance)}<td class="${r.delta > 0 ? 'up' : r.delta < 0 ? 'down' : ''}">${fmtSigned(r.delta, 0)}</td></tr>`).join('')}</tbody></table>`);
    setHTML(this.$('.fpp-foot'), `<span>Volume <b>${fmtVol(f.total)}</b></span><span>Buy <b class="up">${fmtVol(f.buy)}</b></span><span>Sell <b class="down">${fmtVol(f.sell)}</b></span><span>Delta${isDhanSymbol(this.root) ? ' (estimated)' : ''} <b class="${f.delta >= 0 ? 'up' : 'down'}">${fmtSigned(f.delta, 0)}</b></span><span>${step === 1 ? '1 tick' : step + ' ticks'} a row</span>`);
  }
  destroy() { for (const f of this.docOffs || []) f(); super.destroy(); }
}
