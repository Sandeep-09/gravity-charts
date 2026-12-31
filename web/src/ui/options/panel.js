// Options panel for the dock: chain, levels, exposure, volatility and flow. Every view keeps its source and age in sight.
import { icon } from '../../icons.js';
import { T } from '../../chart/theme.js';
import { escapeHTML as esc, store } from '../../util.js';
import { cash, chainUrl, expiryText, historyUrl, pct, short, sourceText, strikeText, viewUrl, VIEW_TTL } from './client.js';
import { drawGraph } from './draw.js';
import { findStrategies, legText } from './strategies.js';

const TABS = [['chain', 'Chain'], ['levels', 'Levels'], ['exposure', 'Exposure'], ['volatility', 'Volatility'], ['flow', 'Flow'], ['finder', 'Finder']], ONE_EXPIRY = new Set(['chain', 'finder']);
const facts = rows => `<dl class="op-facts">${rows.map(([k, v, n]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd>${n ? `<small>${esc(n)}</small>` : ''}</div>`).join('')}</dl>`;
const seg = (name, label, list, now) => `<div class="op-seg" role="group" aria-label="${label}">${list.map(([id, l, off, tip]) => `<button type="button" data-${name}="${id}" aria-pressed="${id === now}" ${off ? 'disabled' : ''} ${tip ? `title="${esc(tip)}"` : ''}>${l}</button>`).join('')}</div>`;
const table = (cls, head, rows, label) => `<div class="op-scroll" tabindex="0" role="region" aria-label="${label}"><table class="${cls}"><thead><tr>${head.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
const num = (v, d = 2) => (v == null ? '—' : v.toFixed(d)), quote = v => num(v, v >= 1000 ? 1 : 2), iv = v => pct(v == null ? null : v * 100);

export class OptionsPanel {
  constructor(dock, { request = (...a) => fetch(...a) } = {}) {
    this.app = dock.app; this.request = request; this.tab = store.get('optionsTab', 'chain'); if (!TABS.some(t => t[0] === this.tab)) this.tab = 'chain';
    this.sides = store.get('optionsSides', 'both'); this.method = store.get('optionsMethod', 'oi'); this.grid = 'gex'; this.metric = 'gex'; this.move = +store.get('optionsMove', 1) || 0; this.picked = 0; this.expiry = null; this.chain = null; this.root = null; this.raf = 0; this.serial = 0;
    this.el = document.createElement('section'); this.el.className = 'panel panel-options'; this.el.setAttribute('aria-label', 'Options');
    this.el.innerHTML = `<div class="panel-head"><span class="panel-title">Options</span><span class="op-sym"></span><span class="sp"></span><button type="button" data-act="refresh" data-tip="Refresh" aria-label="Refresh">${icon('refresh-cw', 13, 1.8)}</button><button type="button" data-act="close" data-tip="Close panel" aria-label="Close panel">${icon('x', 14, 1.8)}</button></div>
      <div class="op-source" role="status"></div><div class="op-tabs" role="tablist" aria-label="Options">${TABS.map(([id, l]) => `<button type="button" role="tab" class="tabbtn" id="op-tab-${id}" data-tab="${id}" aria-controls="op-body">${l}</button>`).join('')}</div>
      <div class="op-strip" role="group" aria-label="Expiry"></div><div class="op-body" id="op-body" role="tabpanel" tabindex="0"></div>`;
    this.el.addEventListener('click', e => this.onClick(e));
    this.el.addEventListener('change', e => { if (e.target.dataset.in === 'move') { const n = parseFloat(e.target.value); if (Number.isFinite(n) && Math.abs(n) <= 50) { this.move = n; store.set('optionsMove', n); this.picked = 0; } return this.render(); } if (e.target.dataset.in === 'chain') { this.chain = e.target.value; this.expiry = null; this.clear(); this.load(); } });
    this.el.querySelector('.op-tabs').addEventListener('keydown', e => { const k = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!k) return; e.preventDefault(); const at = TABS.findIndex(t => t[0] === this.tab); this.setTab(TABS[(at + k + TABS.length) % TABS.length][0]); this.el.querySelector(`[data-tab="${this.tab}"]`).focus(); });
    this.size = new ResizeObserver(() => this.paint()); this.size.observe(this.el);
    this.timer = setInterval(() => { if (document.hidden) return; if (Date.now() - (this.at || 0) >= VIEW_TTL) this.load(); else this.renderSource(); }, 15000);
  }
  schedule() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); }); }
  setRoot(root) { this.root = root; this.expiry = null; this.chain = null; this.clear(); this.load(); }
  clear() { this.view = this.quotes = this.history = null; this.failed = false; this.render(); }
  destroy() { this.closed = true; this.serial++; clearInterval(this.timer); cancelAnimationFrame(this.raf); this.size.disconnect(); this.el.remove(); }
  setTab(id) { this.tab = id; store.set('optionsTab', id); this.el.querySelector('.op-body').scrollTop = 0; this.render(); this.load(); }

  async load() {
    if (!this.root || this.closed) return;
    const mine = ++this.serial, get = async url => { const r = await this.request(url, { cache: 'no-store' }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };
    this.at = Date.now(); const q = { chain: this.chain, expiry: this.expiry || (ONE_EXPIRY.has(this.tab) ? 'nearest' : 'all'), method: this.method };
    try {
      const [view, extra] = await Promise.all([get(viewUrl(this.root, q)), ONE_EXPIRY.has(this.tab) ? get(chainUrl(this.root, { chain: this.chain, expiry: this.expiry || 'nearest' })) : this.tab === 'exposure' ? get(historyUrl(this.root, q)) : null]);
      if (mine !== this.serial) return;                             // a newer request has started
      this.view = view; this.failed = false; if (ONE_EXPIRY.has(this.tab)) this.quotes = extra; else if (this.tab === 'exposure') this.history = extra;
      if (view.status === 'loading') setTimeout(() => { if (mine === this.serial) this.load(); }, 3000);
    } catch { if (mine !== this.serial) return; this.failed = true; }
    this.render();
  }
  set(sel, html) {
    const n = this.el.querySelector(sel); if (n._html === html) return; const a = document.activeElement, key = n.contains(a) ? Object.entries(a.dataset || {})[0] : null; n._html = html; n.innerHTML = html;
    if (key) [...n.querySelectorAll('button, select')].find(b => b.dataset[key[0]] === key[1])?.focus();
  }
  renderSource() {
    const v = this.view; if (!v?.source) return this.set('.op-source', '');
    const pick = v.chains?.length > 1 ? `<label>Chain <select data-in="chain">${v.chains.map(c => `<option ${c === v.chain ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>` : '';
    this.set('.op-source', `<p class="${v.stale || this.failed ? 'warn' : ''}">${esc(sourceText(v))}${this.failed ? ' The last refresh failed.' : ''} ${v.message ? esc(v.message) : ''}</p>${v.source.standIn ? `<p><strong>Stand-in.</strong> ${esc(v.source.standIn)}</p>` : ''}${pick}`);
  }
  render() {
    const v = this.view, ready = v?.status === 'ready';
    this.el.querySelector('.op-sym').textContent = this.root || '';
    for (const [id] of TABS) { const b = this.el.querySelector(`[data-tab="${id}"]`); b.classList.toggle('active', id === this.tab); b.setAttribute('aria-selected', String(id === this.tab)); b.tabIndex = id === this.tab ? 0 : -1; }
    this.el.querySelector('.op-body').setAttribute('aria-labelledby', 'op-tab-' + this.tab); this.renderSource();
    const one = ready && ONE_EXPIRY.has(this.tab), now = this.expiry || (one ? v.chosen[0] : 'all');
    this.set('.op-strip', !ready ? '' : (one ? [] : [['all', 'All', '']]).concat(v.expiries.map(e => [e.id, expiryText(e.id), e.days < 1 ? 'today' : e.days === 1 ? '1 day' : `${e.days} days`])).map(([id, l, s]) => `<button type="button" data-expiry="${esc(id)}" aria-pressed="${id === now}"><b>${esc(l)}</b>${s ? `<span>${s}</span>` : ''}</button>`).join(''));
    if (!ready) return this.set('.op-body', this.failed ? '<p class="op-empty">Option data could not be loaded.</p><button type="button" class="btn" data-act="refresh">Try again</button>' : !v || v.status === 'loading' ? '<p class="op-empty">Loading option data…</p>' : `<p class="op-empty">${esc(v.message || 'Option data is not available.')}</p>`);
    this.set('.op-body', this[this.tab + 'View'](v)); this.paint();
  }
  methods(v) { const m = v.method; return `${seg('method', 'Dealer position', [['oi', 'Open interest'], ['flow', 'Dealer flow', !m.flowAvailable, m.reason]], m.used)}<p class="op-hint">${esc(m.text)} ${m.reason ? esc(m.reason) + ' ' : ''}Share from open interest: ${pct((m.fallbackShare ?? 1) * 100, 0)}.${v.missing.greeks ? ` ${v.missing.greeks} of ${v.missing.contracts} contracts have no Greeks and are left out of exposure.` : ''}</p>`; }

  levelsView(v) {
    const l = v.levels, t = v.totals, unit = v.ratio ? '' : '<p class="op-hint warn">There is no chart price for the time of this chain, so strikes are the option’s own.</p>';
    return `${this.methods(v)}${unit}${facts([[v.method.used === 'flow' ? 'Most positive gamma' : 'Call wall', strikeText(l.callWall), v.method.used === 'flow' ? '' : 'Most call open interest'], [v.method.used === 'flow' ? 'Most negative gamma' : 'Put wall', strikeText(l.putWall), v.method.used === 'flow' ? '' : 'Most put open interest'], ['Gamma flip', strikeText(l.flip && +l.flip.toFixed(2)), v.curve.reason || 'Nearest price where total gamma is zero'], ['Max pain', strikeText(l.maxPain), l.painExpiry ? expiryText(l.painExpiry) + ' only' : ''], ['Net gamma, 1% move', cash(t.gex, v)], ['Puts for each call', num(t.putCallOi), 'Open interest'], ['Expected move', v.move ? `±${strikeText(+v.move.value.toFixed(2))}` : '—', v.move ? `${pct(v.move.percent, 2)} by ${expiryText(v.chosen[0])}` : ''], ['Price', strikeText(v.chartSpot && +v.chartSpot.toFixed(2)), `Underlying ${strikeText(v.spot)}`]])}
      <h3>Strongest strikes</h3>${l.strongest.length ? `<ol class="op-list">${l.strongest.map(s => `<li><b>${strikeText(s.strike)}</b><span>${cash(s.gex, v)}</span><span>${pct(s.share * 100, 0)} of all gamma</span></li>`).join('')}</ol>` : '<p class="op-empty">No gamma for this chain.</p>'}
      <h3>Strike and expiry grid</h3>${seg('grid', 'Grid values', [['gex', 'Gamma'], ['oi', 'Open interest'], ['vol', 'Volume']], this.grid)}${this.gridTable(v)}`;
  }
  gridTable(v) {
    const g = v.grid, data = g[this.grid], all = data.flat().filter(x => x != null); if (!all.length) return '<p class="op-empty">This source does not give these values.</p>';
    const max = Math.max(...all.map(Math.abs)) || 1, spot = v.chartSpot ?? v.spot, near = g.strikes.reduce((a, b) => (Math.abs(b - spot) < Math.abs(a - spot) ? b : a), Infinity), f = this.grid === 'gex' ? x => cash(x, v) : x => short(x);
    return table('op-grid', ['Strike', ...g.expiries.map(expiryText)], g.strikes.map((k, y) => `<tr class="${k === near ? 'near' : ''}"><th scope="row">${strikeText(k)}</th>${data.map(c => `<td${c[y] ? ` class="${c[y] > 0 ? 'pos' : 'neg'}" style="--h:${Math.round(Math.sqrt(Math.abs(c[y]) / max) * 42)}%"` : ''}>${c[y] == null ? '—' : f(c[y])}</td>`).join('')}</tr>`), 'Strike and expiry grid');
  }
  exposureView(v) {
    const h = this.history, cols = h?.columns?.length || 0;
    return `${this.methods(v)}${seg('metric', 'Exposure', [['gex', 'Gamma'], ['dex', 'Delta'], ['vex', 'Vanna'], ['charm', 'Charm']], this.metric)}<h3>By strike</h3>${v.totals[this.metric] == null ? '<p class="op-empty">This exposure cannot be worked out from this source.</p>' : '<canvas data-plot="strike" role="img" aria-label="Exposure by strike"></canvas>'}
      <h3>Total gamma at other prices</h3>${v.curve.points.length ? '<canvas data-plot="curve" role="img" aria-label="Gamma exposure at other prices"></canvas><p class="op-hint">Volatility is held the same.</p>' : `<p class="op-empty">${esc(v.curve.reason)}</p>`}
      <h3>Strike by time</h3>${cols ? `<canvas data-plot="heat" role="img" aria-label="Exposure by strike and time"></canvas><p class="op-hint">${cols} recorded ${cols === 1 ? 'time' : 'times'}, ${h.columns.at(-1).method === 'flow' ? 'estimated dealer flow' : 'open-interest method'}. It records only while option data is loaded.</p>` : '<p class="op-empty">Nothing is recorded yet.</p>'}`;
  }
  volatilityView(v) {
    const c = v.context, some = v.expiries.some(e => e.atmIv != null); if (!some) return '<p class="op-empty">This source gives no volatility.</p>';
    return `${facts([['30-day volatility', iv(v.volatility.iv30)], ['Rank', c.rank == null ? '—' : c.rank.toFixed(0), c.rank == null ? `${c.days} of ${c.needed} days recorded` : `${c.days} days`], ['Moves over 20 days', iv(c.realized20), c.realized20 == null ? 'Needs 21 recorded days' : 'Realized']])}
      <h3>By expiry</h3><canvas data-plot="term" role="img" aria-label="Volatility by expiry"></canvas><h3>Smile, ${expiryText(v.volatility.smileExpiry)}</h3><canvas data-plot="smile" role="img" aria-label="Volatility by strike"></canvas>
      ${table('op-table', ['Expiry', 'At the money', '25-delta skew', 'Expected move'], v.expiries.map(e => `<tr><th scope="row">${expiryText(e.id)}</th><td>${iv(e.atmIv)}</td><td>${e.skew == null ? '—' : (e.skew > 0 ? '+' : '') + e.skew.toFixed(1).replace('-', '−')}</td><td>${e.move ? '±' + pct(e.move.percent, 2) : '—'}</td></tr>`), 'Volatility by expiry')}<p class="op-hint">Skew is call less put volatility, in points. ${esc(v.model)}</p>`;
  }
  flowView(v) {
    const f = v.flow, t = v.totals, kind = r => (r === 'C' ? 'call' : 'put'), rows = list => list.map(x => `<tr><th scope="row">${expiryText(x.expiry)} ${strikeText(x.strike)} ${kind(x.right)}</th><td>${short(x.qty)}</td><td>${short(x.oi)}</td><td>${cash(x.premium, v)}</td></tr>`), sum = k => f.buckets.reduce((a, b) => a + b[k], 0);
    const none = f.latest.length ? '' : `<p class="op-empty">${t.callVol == null ? 'This source gives no volume.' : 'No activity seen yet. It starts with the second chain of the day.'}</p>`;
    return `<p class="op-hint">${esc(f.kind)} Orders split over exchanges cannot be recognised, so sweeps are not shown.</p>${facts([['Call premium seen', cash(f.latest.length ? sum('call') : null, v)], ['Put premium seen', cash(f.latest.length ? sum('put') : null, v)], ['Net premium', f.hasSide && f.latest.length ? cash(sum('net'), v) : '—', f.hasSide ? 'Bullish less bearish' : 'Needs trades with a side'], ['Puts for each call', num(t.putCallVol), 'Volume today']])}${none}
      ${f.top.length ? `<h3>Largest contracts</h3>${table('op-table', ['Contract', 'Size', 'Open int.', 'Premium'], rows(f.top.slice(0, 10)), 'Largest contracts')}<h3>Unusual</h3>${f.unusual.length ? table('op-table', ['Contract', 'Size', 'Open int.', 'Premium'], rows(f.unusual.slice(0, 10)), 'Unusual contracts') : `<p class="op-empty">None. Unusual means more traded than open, and at least ${cash(50000, v, 0)}.</p>`}
      <h3>Latest</h3>${table('op-table', ['Time', 'Contract', 'Size', 'Price', 'Side'], f.latest.slice(0, 30).map(x => `<tr><td>${new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: this.app.tz }).format(x.t)}</td><th scope="row">${expiryText(x.expiry)} ${strikeText(x.strike)} ${kind(x.right)}</th><td>${short(x.qty)}</td><td>${num(x.px)}</td><td>${x.side == null ? 'Not known' : x.side > 0 ? 'Bought' : x.side < 0 ? 'Sold' : 'Between'}</td></tr>`), 'Latest activity')}` : ''}`;
  }

  paint() {
    const v = this.view; if (v?.status !== 'ready') return;
    for (const c of this.el.querySelectorAll('canvas[data-plot]')) {
      const w = c.clientWidth, h = c.clientHeight, d = devicePixelRatio || 1; if (!w || !h) continue; c.width = Math.round(w * d); c.height = Math.round(h * d); const x = c.getContext('2d'); x.scale(d, d); const r = { x: 0, y: 0, w, h }, spot = v.chartSpot ?? v.spot, p = v2 => pct(v2);
      const kind = c.dataset.plot, near = v.rows.filter(o => Math.abs(o.strike / spot - 1) <= 0.1);
      if (kind === 'strike') drawGraph(x, r, { series: [{ type: 'bars', points: near.map(o => [o.strike, o[this.metric]]), color: T.line2, down: T.line4 }], marks: [{ x: spot, label: 'Price' }], format: n => cash(n, v), xFormat: strikeText });
      if (kind === 'curve') drawGraph(x, r, { series: [{ type: 'line', points: v.curve.points, color: T.line1 }], marks: [{ x: spot, label: 'Price' }, { x: v.levels.flip, label: 'Flip' }], format: n => cash(n, v), xFormat: strikeText });
      if (kind === 'smile') drawGraph(x, r, { series: [{ type: 'line', points: v.volatility.smile.map(([k, s]) => [k, s * 100]), color: T.line1 }], marks: [{ x: spot, label: 'Price' }], format: p, xFormat: strikeText, zero: false });
      if (kind === 'term') { const e = v.expiries.filter(o => o.atmIv != null); drawGraph(x, r, { categories: e.map(o => expiryText(o.id)), series: [{ type: 'line', points: e.map((o, i) => [i, o.atmIv * 100]), color: T.line1 }], format: p, zero: false }); }
      if (kind === 'heat') this.paintHeat(x, w, h);
      if (kind === 'payoff' && this.shown) { const { pick, spot: s, target } = this.shown, lo = Math.min(s, target, ...pick.legs.map(l => l.strike)), hi = Math.max(s, target, ...pick.legs.map(l => l.strike)), pad = Math.max((hi - lo) * 0.35, s * 0.004), xs = [...new Set([...Array.from({ length: 61 }, (_, i) => lo - pad + i * (hi - lo + 2 * pad) / 60), ...pick.legs.map(l => l.strike)])].sort((a, b) => a - b); drawGraph(x, r, { series: [{ type: 'line', points: xs.map(k => [k, pick.profit(k)]), color: T.line1 }], marks: [{ x: s, label: 'Price' }, { x: target, label: 'Target' }], format: n => cash(n, v), xFormat: strikeText }); }
    }
  }
  paintHeat(x, w, h) {
    const cols = this.history.columns, k = { gex: 1, dex: 2, vex: 3, charm: 4 }[this.metric], strikes = [...new Set(cols.flatMap(c => c.rows.map(r => r[0])))].sort((a, b) => b - a), max = Math.max(...cols.flatMap(c => c.rows.map(r => Math.abs(r[k] ?? 0)))) || 1, at = new Map(strikes.map((s, i) => [s, i])), left = 54, bottom = 16, cw = (w - left) / cols.length, rh = (h - bottom) / strikes.length;
    cols.forEach((c, i) => c.rows.forEach(r => { if (r[k] == null) return; x.globalAlpha = Math.sqrt(Math.abs(r[k]) / max) * 0.85; x.fillStyle = r[k] > 0 ? T.line2 : T.line4; x.fillRect(left + i * cw, at.get(r[0]) * rh, Math.max(1, cw - (cw > 6 ? 1 : 0)), Math.max(1, rh - (rh > 6 ? 1 : 0))); }));
    x.globalAlpha = 1; x.fillStyle = T.text2; x.font = '10px Inter, sans-serif'; x.textBaseline = 'middle'; x.textAlign = 'right'; const every = Math.ceil(14 / rh); strikes.forEach((s, i) => { if (i % every === 0) x.fillText(strikeText(s), left - 6, (i + 0.5) * rh); });
    const time = t => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: this.app.tz }).format(t); x.textAlign = 'left'; x.fillText(time(cols[0].t), left, h - 6); if (cols.length > 1) { x.textAlign = 'right'; x.fillText(time(cols.at(-1).t), w, h - 6); }
  }
  onClick(e) {
    const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
    if (d.act === 'close') return this.app.togglePanel('options', false);
    if (d.act === 'refresh') return this.load();
    if (d.tab) return this.setTab(d.tab);
    if (d.expiry) { this.expiry = d.expiry === 'all' ? null : d.expiry; return this.load(); }
    if (d.method) { this.method = d.method; store.set('optionsMethod', d.method); return this.load(); }
    if (d.sides) { this.sides = d.sides; store.set('optionsSides', d.sides); }
    if (d.pick) this.picked = +d.pick;
    if (d.grid) this.grid = d.grid; if (d.metric) this.metric = d.metric;
    this.render();
  }

  /** Positions with a limited loss, compared at the price the user expects on the chosen expiry. */
  finderView(v) {
    const q = this.quotes, field = `<label class="op-move">Expected move by expiry, % <input type="number" data-in="move" value="${this.move}" min="-50" max="50" step="0.25"></label>`;
    this.shown = null;
    if (!q || q.status !== 'ready') return field + '<p class="op-empty">Loading the chain…</p>';
    const spot = q.spot, target = spot * (1 + this.move / 100), found = findStrategies({ rows: q.rows, spot, target, multiplier: v.multiplier || 1 }), m = q.move;
    const head = `${field}<p class="op-hint">${esc(v.source.underlying)} from ${strikeText(+spot.toFixed(2))} to ${strikeText(+target.toFixed(2))} on ${expiryText(q.expiry)}.${m ? ` Options price in about ±${pct(m.percent, 2)}.` : ''} Use a minus sign for a fall, 0 for flat.</p>`;
    if (!found.length) return `${head}<p class="op-empty">Nothing here gains at that price, or the source gives no prices.</p>`;
    const at = Math.min(this.picked, found.length - 1), pick = found[at]; this.shown = { pick, spot, target };
    return `${head}${table('op-table op-find', ['Position', 'At target', 'Can lose', 'Gain for each 1 lost'], found.map((s, i) => `<tr class="${i === at ? 'near' : ''}"><th scope="row"><button type="button" data-pick="${i}" aria-pressed="${i === at}">${esc(s.name)}</button></th><td>${cash(s.atTarget, v)}</td><td>${cash(s.maxLoss, v)}</td><td>${num(s.ratio)}</td></tr>`), 'Positions compared')}
      <h3>${esc(pick.name)}</h3><canvas data-plot="payoff" role="img" aria-label="Profit at expiry by price"></canvas>
      <ul class="op-legs">${pick.legs.map(l => `<li><span>${legText(l)}</span><b>${quote(l.px)}</b></li>`).join('')}</ul>
      ${facts([[pick.cost >= 0 ? 'Cost' : 'Received', cash(Math.abs(pick.cost), v)], ['Can gain', pick.maxGain == null ? 'No limit' : cash(pick.maxGain, v)], ['Breaks even at', pick.breakEven.map(b => strikeText(+b.toFixed(2))).join(' and ') || '—'], ['Fits a view of', pick.view]])}
      <p class="op-hint">A comparison, not advice. It assumes one contract a leg held to expiry, ${pick.lastPrices ? 'uses last prices because there are no quotes, which can be old' : 'buys at the ask and sells at the bid'}, and leaves out fees. A high gain for each 1 lost usually means it is unlikely. The prices are as old as the chain.</p>`;
  }

  /** The chain table: calls on the left, puts on the right, the strike in the middle. */
  chainView(v) {
    const q = this.quotes, sides = seg('sides', 'Show', [['both', 'Calls and puts'], ['call', 'Calls'], ['put', 'Puts']], this.sides);
    if (!q || q.status !== 'ready') return sides + '<p class="op-empty">Loading the chain…</p>';
    if (!q.rows.length) return sides + '<p class="op-empty">No contracts for this expiry.</p>';
    const COLS = [['iv', 'IV', iv], ['delta', 'Delta', x => num(x)], ['oi', 'Open', short], ['vol', 'Volume', short], ['last', 'Last', quote], ['bid', 'Bid', quote], ['ask', 'Ask', quote]], has = COLS.filter(([k]) => q.rows.some(r => r.call?.[k] != null || r.put?.[k] != null));
    const few = q.rows.some(r => r.call?.bid != null || r.put?.bid != null) ? ['iv', 'oi', 'bid', 'ask'] : ['iv', 'delta', 'oi', 'vol'];   // both sides must fit the dock
    const call = this.sides !== 'put' ? (this.sides === 'both' ? has.filter(c => few.includes(c[0])) : has) : [], put = this.sides !== 'call' ? [...(this.sides === 'both' ? has.filter(c => few.includes(c[0])) : has)].reverse() : [];
    const i = q.rows.reduce((a, r, n) => (Math.abs(r.strike - q.spot) < Math.abs(q.rows[a].strike - q.spot) ? n : a), 0), rows = q.rows.slice(Math.max(0, i - 20), i + 21), cell = (o, [k, , f], money) => `<td class="${money ? 'itm' : ''}">${o ? esc(f(o[k])) : '—'}</td>`;
    const m = q.move, sub = `<tr class="op-side">${call.length ? `<th colspan="${call.length}" scope="colgroup">Calls</th>` : ''}<th></th>${put.length ? `<th colspan="${put.length}" scope="colgroup">Puts</th>` : ''}</tr>`;
    return `${sides}<p class="op-hint">${esc(v.source.underlying)} at ${strikeText(q.spot)}${m ? `. Expected move ±${pct(m.percent, 2)} by ${expiryText(q.expiry)}, ${esc(m.method)}` : ''}. Strikes are the option’s own. Shaded prices are in the money. Open means open interest.</p>
      <div class="op-scroll" tabindex="0" role="region" aria-label="Option chain"><table class="op-chain"><thead>${sub}<tr>${call.map(c => `<th scope="col">${c[1]}</th>`).join('')}<th scope="col">Strike</th>${put.map(c => `<th scope="col">${c[1]}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr class="${r === q.rows[i] ? 'near' : ''}">${call.map(c => cell(r.call, c, r.strike < q.spot)).join('')}<th scope="row">${strikeText(r.strike)}</th>${put.map(c => cell(r.put, c, r.strike > q.spot)).join('')}</tr>`).join('')}</tbody></table></div>`;
  }
}
