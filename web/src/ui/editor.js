// Script editor: write an indicator, run it on the open chart's bars, read its console, line times and warnings.
// Scripts only ever run in the sandbox (editor/sandbox.js); this file treats their text and results as data.
import { SidePanel, setHTML, emptyState, download, pickFile } from './panel-kit.js';
import { cleanResult, plainBars } from './editor/sandbox.js';
import { userScripts, TEMPLATES, exportScripts, parseScripts, newSandbox, brokerOptions } from './editor/scripts.js';
import { highlight, hints, instrument, scan } from './editor/scan.js';
import { summary } from './editor/report.js';
import { replayable } from '../data/replay.js';
import { escapeHTML, fmtCrosshairTime, fmtSigned, store } from '../util.js';

export { userScripts };
const HELP = [['bars, open, high, low, close, volume, buyVolume, sellVolume, time', 'one entry a bar, oldest first'], ['input(name, value, { min, max, step, options })', 'a setting'], ['plot(title, series, { type, color, width })', 'a line, or type: "histogram"'], ['mark(i, text, { above, color })', 'a label at bar i'], ['level(value, { color })', 'a horizontal line'], ['log(...)', 'write to the console'],
  ['sma, ema, rma, wma, stdev, highest, lowest, sum, change, rsi (series, length)', 'a new series'], ['atr(length), crossOver(a, b), crossUnder(a, b), series(i => …)', 'a new series'], ['onBar(i => { … })', 'strategy only: runs after each finished bar; bars and series end at bar i'], ['buy(size, { limit, stop, stopLoss, takeProfit }), sell(…), exit(), protect({ stopLoss, takeProfit })', 'strategy orders; they work during the next bar only'], ['account.position, .entryPrice, .equity, .trades', 'the test account'], ['colours', 'up, down, accent, text, muted, warn, line1 to line8; add /40 for 40% strength']];

export class EditorPanel extends SidePanel {
  constructor(dock, { scripts = userScripts, sandbox = newSandbox } = {}) {
    super(dock, 'editor', 'Scripts'); this.scripts = scripts; this.box = null; this.makeBox = sandbox; this.tab = 'console'; this.out = null;
    this.headButton('arrow-up-from-line', 'Export or import scripts', () => { const f = this.$('.ed-files'); f.hidden = !f.hidden; });
    this.headButton('plus', 'New script', () => this.open(null));
    this.body.innerHTML = `<div class="ed-files" hidden><button class="sp-btn" data-e="export">Export all</button><button class="sp-btn" data-e="import">Import</button><span class="sp-note">Scripts are kept in this browser only. Only import scripts you want to run.</span></div>
      <p class="sp-note ed-msg" role="status"></p><div class="ed-start sp-scroll"></div>
      <div class="ed-main" hidden><div class="ed-line"><button class="sp-btn" data-e="back" aria-label="All scripts">‹</button><input class="ed-name" maxlength="60" aria-label="Script name"><select class="ed-pane" aria-label="Where it is drawn"><option value="price">On the price</option><option value="own">In its own pane</option></select><select class="ed-kind" aria-label="Kind of script"><option value="indicator">Indicator</option><option value="strategy">Strategy</option></select></div>
        <div class="ed-line ed-find"><input type="search" placeholder="Search in this script" aria-label="Search in this script"><span class="num" role="status"></span><button class="sp-btn" data-e="find" aria-label="Next match">↓</button></div>
        <div class="ed-code"><pre class="ed-num" aria-hidden="true"></pre><div class="ed-text"><pre aria-hidden="true"></pre><textarea spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off" aria-label="Script source. Tab adds two spaces; press Escape first to leave with Tab."></textarea></div></div>
        <div class="ed-line"><button class="sp-btn primary" data-e="run">Run</button><button class="sp-btn" data-e="chart">Add to chart</button><button class="sp-btn" data-e="time">Time lines</button><span class="sp"></span><button class="sp-btn" data-e="delete">Delete</button></div>
        <details class="ed-set" hidden><summary>Test account</summary><form><label>Starting equity <input name="equity" type="number" min="1" step="any"></label><label>Size <input name="size" type="number" min="0" step="any"></label><label>Size is <select name="sizeType"><option value="fixed">contracts or shares</option><option value="percent">% of equity</option><option value="cash">money</option></select></label><label>Commission a unit <input name="commission" type="number" min="0" step="any"></label><label>Commission % <input name="commissionPct" type="number" min="0" step="any"></label><label>Slippage in ticks <input name="slippage" type="number" min="0" step="any"></label><label>Simulated fill alerts <select name="alerts"><option value="0">Off</option><option value="1">On chart at bar close</option></select></label></form></details>
        <div class="ed-tabs" role="tablist">${[['results', 'Results'], ['console', 'Console'], ['time', 'Line times'], ['help', 'Help']].map(([k, l]) => `<button role="tab" data-tab="${k}">${l}</button>`).join('')}</div><div class="ed-out sp-scroll" role="tabpanel" tabindex="0"></div></div>`;
    this.$ = s => this.body.querySelector(s); this.ta = this.$('textarea'); this.pre = this.$('.ed-text pre'); this.nums = this.$('.ed-num');
    this.body.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.e) this.act(b.dataset.e); else if (b.dataset.tab) { this.tab = b.dataset.tab; this.show(); } else if (b.dataset.open) this.open(b.dataset.open); else if (b.dataset.tpl) this.create(TEMPLATES[+b.dataset.tpl]); else if (b.dataset.t) this.app.focusTime(+b.dataset.t); else if (b.dataset.line) this.goLine(+b.dataset.line); });
    this.body.addEventListener('keydown', e => { if (e.key !== 'Escape' || this.ta === e.target) e.stopPropagation(); }); // the chart has single-key shortcuts
    this.ta.oninput = () => { this.paint(); this.keep(); }; this.ta.onscroll = () => this.scroll(); this.ta.onkeydown = e => this.key(e);
    this.$('.ed-name').onchange = () => this.saveNow(); this.$('.ed-pane').onchange = () => this.saveNow(); this.$('.ed-kind').onchange = () => { this.saveNow(); this.kind(); this.show(); };
    this.$('.ed-set form').onsubmit = e => e.preventDefault(); this.$('.ed-set form').onchange = () => { this.saveNow(); this.kind(); };
    const find = this.$('.ed-find input'); find.oninput = () => this.find(false); find.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); this.find(true, e.shiftKey ? -1 : 1); } };
    this.onLeave = () => this.saveNow(); addEventListener('pagehide', this.onLeave);
    this.open(store.get('editorOpen', null));
  }
  say(text) { this.$('.ed-msg').textContent = text; }
  try(fn) { try { this.say(''); return fn(); } catch (e) { this.say(e.message); return null; } }
  open(id) {
    this.saveNow(); const s = id && this.scripts.get(id); this.script = s || null; store.set('editorOpen', s ? s.id : null); this.out = null; this.stop();
    this.$('.ed-start').hidden = !!s; this.$('.ed-main').hidden = !s; this.say(''); if (!s) return this.renderStart();
    this.$('.ed-name').value = s.name; this.$('.ed-pane').value = s.pane; this.$('.ed-kind').value = s.kind; this.kind(); this.ta.value = s.code; this.ta.scrollTop = 0; this.tab = 'console'; this.paint(); this.show(); this.chartButton();
  }
  renderStart() {
    const list = this.scripts.list; setHTML(this.$('.ed-start'), `<h3>Your scripts</h3>${list.length ? `<ul>${list.map(s => `<li><button data-open="${s.id}"><b>${escapeHTML(s.name)}</b><span>${s.kind === 'strategy' ? 'Strategy' : 'Indicator'}</span></button></li>`).join('')}</ul>` : '<p class="sp-note">None yet. Start from a template.</p>'}
      <h3>Templates</h3><ul>${TEMPLATES.map((t, i) => `<li><button data-tpl="${i}"><b>${escapeHTML(t.name)}</b><span>${t.kind === 'strategy' ? 'Strategy' : 'Indicator'}</span></button></li>`).join('')}</ul><p class="sp-note">Scripts are JavaScript. They run closed off from this page, without network, storage or access to your account, and are stopped when they take too long.</p>`);
  }
  create(from) { const s = this.try(() => this.scripts.create(from)); if (s) this.open(s.id); }
  keep() { clearTimeout(this.saver); this.dirty = true; this.saver = setTimeout(() => this.saveNow(), 600); }
  /** Show the parts that belong to this kind of script. */
  kind() { const s = this.script, on = s.kind === 'strategy'; this.$('.ed-set').hidden = !on; this.$('[data-tab=results]').hidden = !on; this.$('[data-e=run]').textContent = on ? 'Test' : 'Run'; if (!on && this.tab === 'results') this.tab = 'console'; if (on) for (const el of this.$('.ed-set form').elements) el.value = s.test[el.name]; }
  /** Saves; a script on a chart is calculated again. */
  saveNow() {
    clearTimeout(this.saver); const s = this.script; if (!s) return; const change = { name: this.$('.ed-name').value, pane: this.$('.ed-pane').value, kind: this.$('.ed-kind').value, code: this.ta.value };
    if (s.kind === 'strategy') change.test = Object.fromEntries([...this.$('.ed-set form').elements].map(el => [el.name, el.name === 'sizeType' ? el.value : el.value === '' ? null : +el.value]));
    if (change.code === s.code && change.name === s.name && change.pane === s.pane && change.kind === s.kind && JSON.stringify(change.test) === JSON.stringify(s.test && Object.fromEntries(Object.keys(change.test || {}).map(k => [k, s.test[k]])))) return; const next = this.try(() => this.scripts.save(s.id, change)); if (next) { this.script = next; this.dirty = false; }
  }
  key(e) {
    const ta = this.ta; if (e.key === 'Escape') { this.leaving = true; return; } const leaving = this.leaving; this.leaving = false;
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); return this.act('run'); }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); return this.$('.ed-find input').focus(); }
    if (e.key === 'Tab' && !leaving && !e.shiftKey) { e.preventDefault(); this.type('  '); }
    else if (e.key === 'Enter') { const before = ta.value.slice(0, ta.selectionStart), indent = /[^\n]*$/.exec(before)[0].match(/^ */)[0]; e.preventDefault(); this.type('\n' + indent + (/[{([]\s*$/.test(before) ? '  ' : '')); }
  }
  type(text) { if (!document.execCommand?.('insertText', false, text)) { this.ta.setRangeText(text, this.ta.selectionStart, this.ta.selectionEnd, 'end'); this.ta.oninput(); } }
  paint() { const code = this.ta.value; this.pre.innerHTML = highlight(code) + '\n'; this.nums.textContent = Array.from({ length: code.split('\n').length }, (_, i) => i + 1).join('\n') + '\n'; this.scroll(); }
  scroll() { this.pre.style.transform = `translate(${-this.ta.scrollLeft}px,${-this.ta.scrollTop}px)`; this.nums.style.transform = `translateY(${-this.ta.scrollTop}px)`; }
  select(a, b) { const ta = this.ta; ta.focus({ preventScroll: true }); ta.setSelectionRange(a, b); const row = ta.value.slice(0, a).split('\n').length - 1; ta.scrollTop = Math.max(0, row * 18 - ta.clientHeight / 2); ta.scrollLeft = 0; this.scroll(); }
  goLine(n) { const rows = this.ta.value.split('\n'), a = rows.slice(0, n - 1).join('\n').length + (n > 1 ? 1 : 0); this.select(a, a + (rows[n - 1] || '').length); }
  find(jump, dir = 1) {
    const q = this.$('.ed-find input').value.toLowerCase(), text = this.ta.value.toLowerCase(), hits = []; if (q) for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + q.length)) hits.push(i);
    if (jump && hits.length) { const from = this.ta.selectionStart; let k = dir > 0 ? hits.findIndex(i => i > from || (i === from && this.ta.selectionEnd === from)) : hits.findLastIndex(i => i < from); if (k < 0) k = dir > 0 ? 0 : hits.length - 1; this.select(hits[k], hits[k] + q.length); this.$('.ed-find input').focus({ preventScroll: true }); this.$('.ed-find span').textContent = `${k + 1} of ${hits.length}`; }
    else this.$('.ed-find span').textContent = q ? `${hits.length} found` : '';
  }
  async act(what) {
    if (what === 'back') return this.open(null); if (what === 'find') return this.find(true); if (what === 'run' || what === 'time') return this.run(what === 'time'); if (what === 'chart') return this.toChart();
    if (what === 'delete') { if (this.sure !== this.script.id) { this.sure = this.script.id; this.$('[data-e=delete]').textContent = 'Really delete?'; return; } const { id } = this.script; this.script = null; this.sure = null; this.try(() => this.scripts.remove(id)); return this.open(null); }
    if (what === 'export') { this.saveNow(); return this.scripts.list.length ? download('gravity-scripts.json', exportScripts(this.scripts.list)) : this.say('There are no scripts to export.'); }
    if (what === 'import') { try { const text = await pickFile('.json,application/json'); if (text == null) return; const got = parseScripts(text); for (const s of got) this.scripts.create(s); this.open(null); this.say(`${got.length} ${got.length === 1 ? 'script' : 'scripts'} imported.`); } catch (e) { this.say(e.message); } }
  }
  stop() { this.gen = (this.gen || 0) + 1; this.box?.close(); this.box = null; }
  job(ch) {
    // a strategy is tested on finished bars only
    const now = this.app.replay?.symFor?.(ch.s.root) ? this.app.replay.cutoff : Date.now(), test = this.script.test, bars = test ? ch.bars.slice(0, replayable(ch.bars, ch.s.tf, ch.s.root, now)) : ch.bars;
    return { broker: test && brokerOptions(test, ch.sym.meta, ch.tick), code: this.script.code, kind: this.script.kind, inputs: {}, bars: plainBars(bars.slice(-5000)), tick: ch.tick, symbol: ch.sym.meta.symbol || ch.s.root, tf: ch.s.tf };
  }
  /** Run on the chart's bars (in replay: only those shown), then look for look-ahead and other mistakes. */
  async run(timed = false) {
    this.saveNow(); const ch = this.app.active; if (!this.script) return null; if (!ch?.bars.length) { this.say('Open a chart first.'); return null; }
    this.stop(); const gen = this.gen, box = this.box = this.makeBox(), job = this.job(ch), out = this.out = { bars: job.bars, tf: ch.s.tf, notes: hints(job.code), busy: true }; this.tab = timed ? 'time' : this.script.test ? 'results' : 'console'; const mine = () => gen === this.gen && !this.destroyed;
    const broken = scan(job.code).error; this.show();
    try {
      const { result, ms } = await box.run(job); if (!mine()) return null; Object.assign(out, cleanResult(result, job.bars), { ms, sum: null }); if (out.account) out.sum = summary(out.account); this.show(); const { inputs } = out;
      if (JSON.stringify(inputs) !== JSON.stringify(this.script.inputs)) this.script = this.scripts.save(this.script.id, { inputs });
      if (timed) { const p = await box.run({ ...job, task: 'profile', timed: instrument(job.code) }); if (!mine()) return null; out.lines = Array.isArray(p.result?.lines) ? p.result.lines.filter(l => Number.isInteger(l?.line) && Number.isFinite(l.ms) && Number.isFinite(l.hits)) : []; }
      else { const c = await box.run({ ...job, task: 'check' }); if (!mine()) return null; out.check = c.result; }
    } catch (e) { if (!mine()) return null; out[out.result ? 'late' : 'error'] = { message: e.message, line: e.line ?? (broken?.line || null) }; if (broken && !out.result) out.error.message = broken.message + '. ' + e.message; }
    out.busy = false; this.show(); return out.result ? out : null;
  }
  async toChart() {
    const ch = this.app.active, { id } = this.script || {}; if (!ch || !id) return; if (this.onChart()) { for (const x of ch.inds.list.filter(x => x.id === 'user_' + id)) ch.inds.remove(x.uid); return this.chartButton(); }
    if (!await this.run()) return; this.scripts.app ||= this.app; if (!this.scripts.register(this.script)) return this.say('The indicator list is still loading. Try again in a moment.');
    if (!ch.inds.add('user_' + id)) this.say('This chart already has the most indicators it can hold.'); this.chartButton();
  }
  onChart() { return !!this.app.active?.inds.list.some(x => x.id === 'user_' + this.script?.id); }
  chartButton() { if (this.script) this.$('[data-e=chart]').textContent = this.onChart() ? 'Remove from chart' : 'Add to chart'; if (this.sure !== this.script?.id) this.$('[data-e=delete]').textContent = 'Delete'; }
  show() {
    for (const b of this.body.querySelectorAll('[role=tab]')) { b.setAttribute('aria-selected', b.dataset.tab === this.tab); } const el = this.$('.ed-out'), o = this.out;
    if (this.tab === 'help') return setHTML(el, `<dl class="ed-help">${HELP.map(([a, b]) => `<dt>${escapeHTML(a)}</dt><dd>${escapeHTML(b)}</dd>`).join('')}</dl>`);
    if (this.tab === 'results') return setHTML(el, this.resultsHTML(o));
    if (this.tab === 'time') return setHTML(el, this.timesHTML(o));
    if (!o) return setHTML(el, emptyState('Not run yet', 'Run uses the bars of the open chart. Ctrl or Cmd with Enter also runs.'));
    const row = (cls, text, line) => `<li class="${cls}">${line ? `<button data-line="${+line}">Line ${+line}</button>` : ''}<span>${escapeHTML(text)}</span></li>`, items = [];
    if (o.error) items.push(row('bad', o.error.message, o.error.line)); if (o.result) items.push(row('good', `Ran on ${o.bars.length} bars in ${o.ms.toFixed(1)} ms. ${o.result.plots.length} ${o.result.plots.length === 1 ? 'plot' : 'plots'}, ${o.result.shapes.length} marks.`));
    for (const w of o.warnings || []) items.push(row('warn', w)); for (const n of o.notes) items.push(row('warn', n.text, n.line)); for (const f of (Array.isArray(o.check?.found) ? o.check.found : []).slice(0, 5)) items.push(row('warn', this.finding(f, o)));
    if (o.check && !o.check.found?.length) items.push(row('good', o.check.cuts ? `No repainting found: finished bars kept their values on ${+o.check.cuts} shorter histories.` : 'Two runs gave the same result.')); if (o.late) items.push(row('warn', 'The check for repainting did not finish. ' + o.late.message)); if (o.busy) items.push(row('', o.result ? 'Checking…' : 'Running…'));
    for (const l of o.logs || []) items.push(row('log', l)); if (o.dropped) items.push(row('warn', `${o.dropped} more lines or marks were left out.`)); setHTML(el, `<ul class="ed-log">${items.join('')}</ul>`);
  }
  finding(f, o) {
    const title = String(f?.title ?? '').slice(0, 60), b = o.bars[f?.i], when = b ? ` at ${fmtCrosshairTime(b.t, this.app.tz, o.tf)}` : '';
    return f?.kind === 'random' ? `${title}: two runs on the same bars gave different results${when}.` : `${title} looks ahead or repaints: its value${when} changed after later bars were added. On a live chart you would have seen something else.`;
  }
  resultsHTML(o) {
    if (o?.error) return emptyState('The test did not run', (o.error.line ? `Line ${o.error.line}: ` : '') + o.error.message); if (!o?.sum) return emptyState(o?.busy ? 'Testing…' : 'Not tested yet', o?.busy ? '' : 'Test trades this strategy on the finished bars of the open chart.');
    const { sum: s, account: a } = o, money = v => (v == null ? '—' : v.toLocaleString('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 })), pct = v => (v == null ? '—' : (v * 100).toFixed(1) + '%'), cls = v => (v > 0 ? 'up' : v < 0 ? 'down' : ''), when = t => fmtCrosshairTime(t, this.app.tz, o.tf).replace(/^\w+, /, '');
    const lo = Math.min(a.start, ...a.equity), hi = Math.max(a.start, ...a.equity), y = v => (hi > lo ? 58 - (v - lo) / (hi - lo) * 56 : 30).toFixed(1), step = Math.max(1, Math.ceil(a.equity.length / 150)), pts = [];
    for (let i = 0; i < a.equity.length; i += step) { const part = a.equity.slice(i, i + step), x = (i / Math.max(1, a.equity.length - 1) * 300).toFixed(1); pts.push(`${x},${y(Math.min(...part))}`, `${x},${y(Math.max(...part))}`); } if (a.equity.length) pts.push(`300,${y(s.end)}`);
    const notes = [`${o.bars.length} finished bars, ${when(o.bars[0].t)} to ${when(o.bars.at(-1).t)}. Orders fill on the next bar; a simulation, not a forecast.`]; if (o.check?.found?.length) notes.unshift('Two runs gave different results. See the console.'); if (a.open) notes.push(`Still open at the end: ${fmtSigned(a.open.size, 2)} from ${a.open.entry.toFixed(2)}, ${fmtSigned(a.open.pnl, 2)} so far, counted in the net result.`); if (a.waiting) notes.push('Orders of the last bar are not filled.'); if (a.refused) notes.push(`${a.refused} orders were too small to place.`); if (a.broke) notes.push('The account was used up and trading stopped.');
    return `<div class="ed-res"><div class="ed-net"><b class="num ${cls(s.net)}">${fmtSigned(s.net, 2)}</b><span class="num">${pct(s.netPct)} on ${money(a.start)}</span></div>
      <svg class="ed-eq" viewBox="0 0 300 60" preserveAspectRatio="none" role="img" aria-label="Equity from ${money(a.start)} to ${money(s.end)}"><line x1="0" x2="300" y1="${y(a.start)}" y2="${y(a.start)}"/><polyline points="${pts.join(' ')}"/></svg>
      <dl>${[['Largest fall', `${money(s.drop)} (${pct(s.dropPct)})`], ['Closed trades', s.trades], ['Won', `${s.won} (${pct(s.winRate)})`], ['Profit factor', s.profitFactor == null ? '—' : s.profitFactor.toFixed(2)], ['Average trade', money(s.average)], ['Average win / loss', `${money(s.avgWin)} / ${money(s.avgLoss)}`], ['Commission paid', money(s.fees)]].map(([k, v]) => `<dt>${k}</dt><dd class="num">${v}</dd>`).join('')}</dl>${notes.map(n => `<p class="sp-note">${escapeHTML(n)}</p>`).join('')}
      ${a.trades.length ? `<table class="sp-table"><caption class="sp-note">${a.trades.length > 100 ? 'The last 100 trades' : 'Trades'}, newest first</caption><thead><tr><th scope="col">Closed</th><th scope="col">Size</th><th scope="col">In</th><th scope="col">Out</th><th scope="col">Result</th></tr></thead><tbody>${a.trades.slice(-100).reverse().map(t => `<tr><td><button data-t="${t.closeT}" aria-label="Show the trade closed ${when(t.closeT)}">${when(t.closeT).replace(/ \d{4}/, '')}</button></td><td>${fmtSigned(t.side * t.size, Number.isInteger(t.size) ? 0 : 2)}</td><td>${t.openPrice.toFixed(2)}</td><td>${t.closePrice.toFixed(2)}</td><td class="${cls(t.pnl)}">${fmtSigned(t.pnl, 2)}</td></tr>`).join('')}</tbody></table>` : ''}</div>`;
  }
  timesHTML(o) {
    if (!o?.lines) return o?.error ? emptyState('The script did not run', o.error.message) : o?.late ? emptyState('The lines could not be timed', o.late.message) : o?.busy ? emptyState('Timing…') : emptyState('No times yet', 'Time lines runs the script several times and shows where the time goes.');
    const total = o.lines.reduce((s, l) => s + l.ms, 0) || 1, src = this.script.code.split('\n');
    return `<table class="sp-table ed-times"><caption class="sp-note">About ${total.toFixed(2)} ms a run with the timer on. Time in a helper counts for the line that calls it.</caption><thead><tr><th scope="col">Line</th><th scope="col">Runs</th><th scope="col">ms</th><th scope="col">Share</th></tr></thead><tbody>${[...o.lines].sort((a, b) => b.ms - a.ms).slice(0, 100).map(l => `<tr><td><button data-line="${l.line}">${l.line}</button> <code>${escapeHTML((src[l.line - 1] || '').trim().slice(0, 60))}</code></td><td>${Math.round(l.hits)}</td><td>${l.ms.toFixed(3)}</td><td style="--w:${Math.round(l.ms / total * 100)}%">${Math.round(l.ms / total * 100)}%</td></tr>`).join('')}</tbody></table>`;
  }
  render() { this.chartButton(); }
  destroy() { this.saveNow(); this.stop(); removeEventListener('pagehide', this.onLeave); super.destroy(); }
}
