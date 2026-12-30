// Bar replay of the active chart. While it runs, the chart's series, symbol, heatmap and indicator requests are
// replaced by versions that end at the replay clock (data/replay.js), so nothing on the chart has to be trusted to
// ignore what came later. The live feed keeps running underneath and is back the moment replay ends.
import { hub, API } from '../data/hub.js';
import { icon } from '../icons.js';
import { HeatLayer } from '../chart/heatmap.js';
import { LvnLayer } from '../chart/lvn-layer.js';
import { IndicatorSources } from '../data/indicator-sources.js';
import { SessionProfiles } from '../data/session-profile.js';
import { projectResponse } from '../data/volume-display.js';
import { ReplaySeries, ReplaySymbol, PracticeAccount, guardedRequest, stepCutoff, replayable, barAt, barEnd, zonedTime, zonedInput } from '../data/replay.js';
import { SidePanel, setHTML, symbolChip } from './panel-kit.js';
import { Emitter, TFS, clamp, fmtDate, fmtHMS, fmtPrice, fmtSigned, store, tfLong } from '../util.js';

export const SPEEDS = [0.5, 1, 2, 5, 10, 20];
const MAX_BARS = 30000;

/** Heatmap columns are kept as received and drawn again as the clock passes them. */
export class ReplayHeat extends HeatLayer {
  constructor(ch, clock) { super(ch); this.clock = clock; }
  build(r, q) {
    this.raw = { r, q }; const res = r.res || q.res, cutoff = this.clock();
    super.build({ ...r, cols: (r.cols || []).filter(c => c.t + res <= cutoff) }, q);
  }
  onLive() {}
  advance() {
    if (!this.raw || !this.img) return;
    if (this.raw.q.to < this.clock()) this.img.builtAt = 0; // the next draw asks for more
    else this.build(this.raw.r, this.raw.q);
  }
}

export class ReplayEngine extends Emitter {
  constructor(app, { api = API, now = Date.now } = {}) {
    super(); this.app = app; this.api = api; this.now = now; this.active = false; this.playing = false; this.picking = false; this.message = '';
    this.speed = store.get('replaySpeed', 2); if (!SPEEDS.includes(this.speed)) this.speed = 2;
    this.account = new PracticeAccount({ balance: store.get('replayBalance', 100000) });
  }
  /** The replayed symbol for a panel, or undefined when this symbol is live. */
  symFor(root) { return this.active && this.sym.root === root ? this.sym : undefined; }
  get all() { return this.series.real.bars; }
  get total() { return replayable(this.all, this.series.tf, this.series.root, this.now()); }
  get index() { return clamp(barAt(this.all, this.cutoff), 0, Math.max(0, this.total - 1)); }
  get price() { return this.series?.bars.at(-1)?.c; }
  get atEnd() { return stepCutoff(this.all, this.cutoff, 1, this.stepOptions()) <= this.cutoff; }
  stepOptions() { return { tf: this.series.tf, res: this.series.res, root: this.series.root, now: this.now() }; }
  resolutions(tf = this.series?.tf || this.app.active?.s.tf) { return TFS.filter(x => x <= tf && tf % x === 0); }

  // ---- start and stop
  pick() {
    this.cancelPick(); const ch = this.app.active; if (!ch) return;
    const down = e => {
      if (e.target !== ch.over) return;
      const x = e.clientX - ch.over.getBoundingClientRect().left; if (x < 0 || x > ch.plotW) return;
      e.preventDefault(); e.stopPropagation(); const i = Math.round(ch.idxAtX(x)); this.cancelPick(); this.start(ch, i);
    };
    const key = e => { if (e.key === 'Escape') { e.stopPropagation(); this.cancelPick(); } };
    ch.el.addEventListener('pointerdown', down, true); document.addEventListener('keydown', key, true); ch.el.classList.add('replay-pick');
    this.offPick = () => { ch.el.removeEventListener('pointerdown', down, true); document.removeEventListener('keydown', key, true); ch.el.classList.remove('replay-pick'); };
    this.picking = true; this.emit('change');
  }
  cancelPick() { if (!this.picking) return; this.picking = false; this.offPick(); this.emit('change'); }

  /** Replay `ch` with bar `index` as the last one shown. */
  start(ch = this.app.active, index = Math.max(0, (ch?.bars.length || 0) - 100)) {
    this.cancelPick(); this.message = '';
    if (!ch?.series?.ready || !ch.bars.length) { this.message = 'Wait for the chart to load.'; this.emit('change'); return false; }
    if (this.active) this.stop();
    const real = ch.series, sym = ch.sym, n = replayable(real.bars, real.tf, real.root, this.now());
    if (!n) { this.message = 'No finished bars to replay.'; this.emit('change'); return false; }
    this.ch = ch; this.sym = new ReplaySymbol(sym, this.api, real.tf);
    this.series = new ReplaySeries(real, this.api, { onRelease: () => this.leave() });
    const wanted = store.get('replayResolution', null); if (this.resolutions(real.tf).includes(wanted)) this.series.res = wanted;
    this.cutoff = barEnd(real.bars, clamp(index, 0, n - 1), real.tf, real.root);
    this.account = new PracticeAccount({ balance: this.account.start, pointValue: +sym.meta.pointValue || 1 });
    const replayed = this.sym; replayed.wanted = () => { if (this.active && this.sym === replayed) replayed.advance(this.cutoff, this.price, this.wants()); };
    this.enter(); this.active = true; this.apply(true); this.rebind();
    this.emit('change'); return true;
  }
  stop() {
    this.cancelPick(); if (!this.active) return;
    const ch = this.ch, keep = hub.getSeries(ch.s.root, ch.s.tf); // keep the live bars loaded while the chart lets go
    ch.attach(); keep.release();
  }

  // swap the chart's data for replay versions; leave() puts everything back
  enter() {
    const ch = this.ch, clock = () => this.cutoff;
    for (const f of ch.offs) f();
    ch.series = this.series; ch.sym = this.sym;
    ch.offs = [
      this.series.on('prepend', () => { this.repaint(true); this.emit('change'); }),
      this.series.on('reset', () => { this.repaint(true); this.emit('change'); }),
      this.series.on('update', () => { this.sym.lastPrice = this.price; this.repaint(true); this.emit('change'); }),
      this.series.on('loading', () => ch.updateLoading()), this.sym.on('loading', () => { ch.updateLoading(); this.emit('change'); }),
      this.sym.on('bigreset', () => ch.invalidate()), this.sym.on('tapeload', () => this.repaint(true)),
      this.sym.on('bookload', () => { if (this.active) { this.sym.emit('book', this.sym.book); this.repaint(true); } }),
    ];
    this.saved = { heat: ch.heat, profiles: ch.sessionProfile.store, inds: ch.inds, lvnNow: ch.lvnLayer.now };
    ch.heat.reset(); ch.heat = new ReplayHeat(ch, clock);
    ch.lvnLayer.close(); ch.lvnLayer.now = () => Infinity; // one request holds the whole session; zones appear when they were locked
    ch.lvnLayer.zones = () => LvnLayer.prototype.zones.call(ch.lvnLayer).filter(z => z.from < this.cutoff);
    ch.lvnLayer.label = () => ch.lvnLayer.status === 'ready' ? `${ch.lvnLayer.zones().length} by this time` : LvnLayer.prototype.label.call(ch.lvnLayer);
    ch.legend.liveState = () => ({ cls: 'stale', text: 'Replay', detail: 'This chart shows a past moment. Exit replay to see live data.' });
    const inds = ch.inds; clearTimeout(inds.timer); inds.timer = 0;
    inds.compute = ind => this.compute(inds, ind);
  }
  /** Fresh request caches. Also needed when the clock goes back: what they hold may be too new. */
  resetRequests() {
    const { ch } = this, clock = () => this.cutoff, changed = this.changed ||= ch.inds.sources.changed;
    ch.inds.sources.close();
    const request = guardedRequest({ clock, tradedSince: t => { const b = this.series.bars; return !!b[barAt(b, t) + 1]; } });
    const sources = ch.inds.sources = new IndicatorSources(() => { if (ch.inds.sources === sources) changed(); }, { now: clock, request });
    sources._detachLive(); // other charts must not get replay answers through the shared live cache
    ch.sessionProfile.close(); if (ch.sessionProfile.store !== this.saved.profiles) ch.sessionProfile.store.close();
    ch.sessionProfile.store = new SessionProfiles({ now: clock });
  }
  leave() {
    const { ch, saved } = this; this.active = false; this.pause();
    ch.heat.reset(); ch.heat = saved.heat;
    ch.sessionProfile.close(); if (ch.sessionProfile.store !== saved.profiles) ch.sessionProfile.store.close(); ch.sessionProfile.store = saved.profiles;
    ch.lvnLayer.close(); delete ch.lvnLayer.zones; delete ch.lvnLayer.label; ch.lvnLayer.now = saved.lvnNow;
    delete ch.legend.liveState; delete saved.inds.compute;
    if (this.changed && !saved.inds.sources.closed) { saved.inds.sources.close(); saved.inds.sources = new IndicatorSources(this.changed); }
    this.changed = null; clearPainted(ch); this.sym.close();
    this.rebind(); this.emit('change');
  }
  /** Indicators that read the live book or outside figures get the recorded book, or say that they cannot run. */
  compute(inds, ind) {
    const run = Object.getPrototypeOf(inds).compute, needs = ind.def.needs || [];
    if (needs.some(n => ['options', 'optView', 'optHistory', 'external'].includes(n))) {
      ind.error = null; ind.result = { plots: [], reason: { kind: 'unavailable', text: 'Not available in replay', detail: 'Only today’s figures are available, and replay must not show them.' } }; return;
    }
    if (!needs.includes('book')) return run.call(inds, ind);
    const def = ind.def, { bars, tf, tfms, root } = this.series, from = bars[Math.max(0, bars.length - 300)]?.t ?? 0, res = Math.max(1000, tfms);
    const e = tf < 86400 ? inds.sources.get(`replay-heat:${from}`, '/api/heatmap?' + new URLSearchParams({ symbol: root, from, to: this.cutoff, res }), res) : null;
    const heat = (e?.value && projectResponse('heatmap', e.value).cols) || [], book = this.sym.book || { ts: this.cutoff - 1, bids: [], asks: [] };
    ind.def = Object.create(def, { compute: { value: ctx => def.compute({ ...ctx, book, heat }) } });
    try { run.call(inds, ind); } finally { ind.def = def; }
  }

  // ---- moving the clock
  wants() {
    const { ch, sym } = this, on = ev => sym.listeners(ev) > 0;
    const book = ch.studyVis('obprof') || ch.inds.list.some(x => x.visible && x.def.needs?.includes('book'));
    return { step: this.series.res * 1000, book: book || on('book'), tape: on('trades') || ch.inds.list.some(x => x.visible && x.def.needs?.includes('trades')), big: true };
  }
  apply(jump = false) {
    if (jump) { this.resetRequests(); this.ch.heat.reset(); }
    const added = this.series.update(this.cutoff);
    if (this.account.rewind(this.cutoff)) this.message = 'Practice orders placed after this moment were taken back.';
    this.sym.advance(this.cutoff, this.price, this.wants());
    if (!this.active) return;
    this.ch.heat.advance(); this.ch.sessionProfile.handle?.refresh();
    this.repaint(jump, added);
  }
  repaint(all, added = 0) {
    const ch = this.ch; if (ch.series !== this.series) return;
    clearPainted(ch); if (ch.ro == null) ch.ro = 5;
    if (all) { ch.inds.recompute(); ch.invalidate(); ch.legend.update(); ch.emit('live'); } else ch.onLive(Math.max(0, added));
  }
  /** Go to a moment. Going back starts the panels again, so no later print stays in them. */
  seek(cutoff) {
    if (!this.active) return; this.message = '';
    const back = cutoff < this.cutoff, far = Math.abs(cutoff - this.cutoff) > this.series.tfms * 3; this.cutoff = cutoff;
    this.apply(back || far); if (back || far) this.rebind(); this.emit('change');
  }
  step(dir = 1) {
    if (!this.active) return; const next = stepCutoff(this.all, this.cutoff, dir, this.stepOptions());
    if (next !== this.cutoff) this.seek(next); else if (dir > 0) { this.pause(); this.message = 'This is the newest finished bar.'; this.emit('change'); }
  }
  seekIndex(i) { if (this.active && this.total) this.seek(barEnd(this.all, clamp(Math.round(i), 0, this.total - 1), this.series.tf, this.series.root)); }
  /** Load older bars until `done(oldest bar time)`; false when the history or the limit ends first. */
  async loadBack(done) {
    const s = this.series, real = s.real;
    while (this.active && this.series === s && !done(real.bars[0]?.t)) {
      if (real.bars.length >= MAX_BARS) return false;
      if (!real.hasMore) return false;
      const n = real.bars.length; this.message = `Loading older bars (${n})…`; this.emit('change');
      if (real.loadingMore || this.now() < (real.holdMoreUntil || 0)) await new Promise(r => setTimeout(r, 120));
      else { await real.loadMore(2500); if (real.bars.length === n && !real.hasMore) return false; }
    }
    return this.active && this.series === s;
  }
  async first() {
    if (!this.active) return; this.pause(); await this.loadBack(() => false); if (!this.active) return;
    this.seekIndex(0); if (this.series.real.hasMore) this.message = `The earliest of the last ${this.all.length} bars. Use a longer interval to go further back.`;
    this.emit('change');
  }
  async jump(ts) {
    if (!this.active || !Number.isFinite(ts)) return; this.pause();
    const found = await this.loadBack(t => t <= ts); if (!this.active) return;
    const i = barAt(this.all, ts + 1);
    this.seekIndex(i); // seek clears the message, so say what happened afterwards
    if (!found && ts < this.all[0].t) this.message = 'There are no bars that old. Showing the first one loaded.';
    else if (i >= this.total) this.message = 'That is after the newest finished bar.';
    this.emit('change');
  }
  play() {
    if (!this.active || this.playing) return; if (this.atEnd) return this.step(1);
    this.playing = true; this.message = ''; const tick = () => { this.timer = setTimeout(tick, 1000 / this.speed); this.step(1); };
    this.timer = setTimeout(tick, 1000 / this.speed); this.emit('change');
  }
  pause() { if (!this.playing) return; this.playing = false; clearTimeout(this.timer); this.emit('change'); }
  toggle() { this.playing ? this.pause() : this.play(); }
  setSpeed(v) { if (SPEEDS.includes(+v)) { this.speed = +v; store.set('replaySpeed', this.speed); this.emit('change'); } }
  setResolution(res) {
    if (!this.active || !this.resolutions().includes(+res)) return; this.series.setResolution(+res); store.set('replayResolution', +res);
    this.apply(true); this.emit('change');
  }
  rebind() { for (const p of this.app.dock?.panels?.values() || []) if (p.root === this.sym.root && p.sym && p.id !== 'replay') p.setRoot(p.root); }
  // ---- practice account
  trade(side, qty) { if (!this.active) return null; const f = this.account.order(side, qty, this.price, this.cutoff - 1); this.emit('change'); return f; }
  flatten() { if (this.active) { this.account.flatten(this.price, this.cutoff - 1); this.emit('change'); } }
  resetAccount(balance) { const v = clamp(+balance || 100000, 1, 1e9); store.set('replayBalance', v); this.account.reset(v); this.emit('change'); }
}
/** Profiles and candles the chart keeps between frames were built from other bars. */
function clearPainted(ch) { ch._vp = null; ch._dsp = null; ch._ha = null; }

const button = (act, label, body, cls = '') => `<button data-r="${act}" class="sp-btn ${cls}" aria-label="${label}" data-tip="${label}">${body}</button>`;
const PLAY = '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4v16l13-8z"/></svg>';
const PAUSE = '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>';

export class ReplayPanel extends SidePanel {
  constructor(dock) {
    super(dock, 'replay', 'Replay'); this.engine = this.app.replay;
    this.body.innerHTML = `<div class="sp-scroll rp">
      <div class="rp-now"><span class="rp-sym"></span><span class="rp-state"></span><strong class="rp-time num"></strong><span class="rp-pos num"></span></div>
      <input type="range" class="rp-slider" min="0" max="0" value="0" step="1" aria-label="Replay position">
      <div class="rp-row rp-main">${button('first', 'First available bar', 'First')}${button('back', 'Step back', icon('chevron-left', 15, 2))}${button('play', 'Play', PLAY, 'primary')}${button('fwd', 'Step forward', icon('chevron-right', 15, 2))}${button('exit', 'Exit replay', 'Exit')}</div>
      <div class="rp-row rp-start">${button('pick', 'Pick a start bar on the chart', 'Pick a start bar', 'primary')}${button('recent', 'Start 100 bars back', '100 bars back')}</div>
      <div class="sp-form"><label for="rp-date">Jump to</label><span class="rp-jump"><input id="rp-date" type="datetime-local">${button('jump', 'Jump to this date', 'Go')}</span>
        <label for="rp-speed">Speed</label><select id="rp-speed">${SPEEDS.map(s => `<option value="${s}">${s} ${s === 1 ? 'step' : 'steps'} a second</option>`).join('')}</select>
        <label for="rp-res">Step size</label><select id="rp-res"></select></div>
      <p class="rp-msg" role="status"></p>
      <section class="rp-account" aria-label="Practice account"><h3>Practice account</h3><div class="rp-kv"></div>
        <div class="rp-row"><label class="rp-qty">Size <input id="rp-qty" type="number" min="1" step="1" value="1"></label>${button('buy', 'Practice buy at the replay price', 'Buy', 'buy')}${button('sell', 'Practice sell at the replay price', 'Sell', 'sell')}${button('flat', 'Close the practice position', 'Close')}</div>
        <div class="rp-row"><label class="rp-qty">Starting balance <input id="rp-balance" type="number" min="1" step="1000"></label>${button('reset', 'Reset the practice account', 'Reset')}</div>
        <div class="rp-trades"></div><p class="sp-note">Orders fill at the last replayed price. They stay in this browser and never reach a broker.</p></section></div>`;
    const $ = this.$ = s => this.body.querySelector(s); $('#rp-balance').value = this.engine.account.start; $('#rp-speed').value = String(this.engine.speed);
    const e = this.engine;
    const acts = { first: () => e.first(), back: () => { e.pause(); e.step(-1); }, play: () => e.toggle(), fwd: () => { e.pause(); e.step(1); }, exit: () => e.stop(), pick: () => (e.picking ? e.cancelPick() : e.pick()), recent: () => e.start(),
      jump: () => e.jump(zonedTime($('#rp-date').value, this.app.tz)), buy: () => e.trade(1, $('#rp-qty').value), sell: () => e.trade(-1, $('#rp-qty').value), flat: () => e.flatten(), reset: () => e.resetAccount($('#rp-balance').value) };
    this.body.addEventListener('click', ev => { const b = ev.target.closest('[data-r]'); if (b) acts[b.dataset.r](); });
    $('#rp-date').onkeydown = ev => { if (ev.key === 'Enter') acts.jump(); };
    $('.rp-slider').oninput = ev => { e.pause(); e.seekIndex(+ev.target.value); };
    $('#rp-speed').onchange = ev => e.setSpeed(ev.target.value); $('#rp-res').onchange = ev => e.setResolution(ev.target.value);
    this.offEngine = e.on('change', () => this.schedule()); this.render();
  }
  status() {
    const { series, sym } = this.engine, notes = [];
    if (series.state === 'loading') notes.push('Loading the unfinished bar…');
    if (series.state === 'missing') notes.push('No finer data was recorded for this bar. It appears once it is complete.');
    if (sym.listeners('book')) {
      const state = sym.hasVolume ? sym.bookStatus : 'missing';
      notes.push(state === 'ready' ? `Order book recorded at ${fmtHMS(sym.book.ts, this.app.tz)}.` : state === 'loading' ? 'Loading the recorded order book…' : 'No order book was recorded for this moment.');
    }
    return notes.join(' ');
  }
  render() {
    const e = this.engine, on = e.active, ch = on ? e.ch : this.app.active, { $ } = this, tz = this.app.tz;
    if (ch) setHTML($('.rp-sym'), symbolChip(ch.sym));
    $('.rp-state').textContent = e.picking ? 'Click a bar on the chart' : !on ? 'Off' : e.playing ? 'Playing' : 'Paused';
    $('.rp-time').textContent = on ? `${fmtDate(e.cutoff, tz)} ${fmtHMS(e.cutoff, tz)}` : 'Live'; $('.rp-pos').textContent = on ? `Bar ${e.index + 1} of ${e.total}` : '';
    const sl = $('.rp-slider'); sl.disabled = !on; sl.max = on ? e.total - 1 : 0; sl.value = on ? e.index : 0; sl.setAttribute('aria-valuetext', on ? `${fmtDate(e.cutoff, tz)} ${fmtHMS(e.cutoff, tz)}` : 'Replay is off');
    for (const k of ['first', 'back', 'play', 'fwd', 'exit', 'jump', 'buy', 'sell', 'flat']) $(`[data-r=${k}]`).disabled = !on;
    if (on && !e.account.position) $('[data-r=flat]').disabled = true;
    $('.rp-start').hidden = on; const pick = $('[data-r=pick]'); pick.textContent = e.picking ? 'Cancel' : 'Pick a start bar'; pick.setAttribute('aria-label', pick.textContent);
    const play = $('[data-r=play]'); setHTML(play, e.playing ? PAUSE : PLAY); play.setAttribute('aria-label', e.playing ? 'Pause' : 'Play'); play.dataset.tip = e.playing ? 'Pause' : 'Play';
    const res = on ? e.series.res : ch?.s.tf; setHTML($('#rp-res'), e.resolutions().map(x => `<option value="${x}">${x === (on ? e.series.tf : ch?.s.tf) ? 'Whole bars' : tfLong(x)}</option>`).join('')); $('#rp-res').value = String(res); $('#rp-res').disabled = !on;
    if (on && document.activeElement !== $('#rp-date')) $('#rp-date').value = zonedInput(e.cutoff, tz);
    $('.rp-msg').textContent = [e.message, on ? this.status() : ''].filter(Boolean).join(' ');
    this.renderAccount(on);
  }
  renderAccount(on) {
    const { account: a, price } = this.engine, d = this.engine.sym?.meta.decimals ?? 2, money = v => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }), pnl = v => `<b class="${v > 0 ? 'up' : v < 0 ? 'down' : ''}">${fmtSigned(v, 2)}</b>`;
    setHTML(this.$('.rp-kv'), `<span>Equity</span><b>${money(a.equity(on ? price : NaN))}</b><span>Position</span><b>${a.position ? `${a.position > 0 ? 'Long' : 'Short'} ${Math.abs(a.position)} at ${fmtPrice(a.average, d)}` : 'None'}</b><span>Open result</span>${pnl(a.open(on ? price : NaN))}<span>Closed result</span>${pnl(a.realized)}`);
    setHTML(this.$('.rp-trades'), a.trades.length ? `<table class="sp-table"><caption class="sr-only">Practice trades</caption><thead><tr><th scope="col">Side</th><th scope="col">Size</th><th scope="col">In</th><th scope="col">Out</th><th scope="col">Result</th></tr></thead><tbody>${a.trades.slice(-20).reverse().map(t => `<tr><td>${t.side > 0 ? 'Long' : 'Short'}</td><td>${t.qty}</td><td>${fmtPrice(t.entry, d)}</td><td>${fmtPrice(t.exit, d)}</td><td>${pnl(t.pnl)}</td></tr>`).join('')}</tbody></table>` : '');
  }
  setRoot(root) { this.root = root; this.schedule(); }
  destroy() { this.offEngine(); super.destroy(); }
}
