// The paper trading panel for the dock: ticket, positions, orders, history, results, agents and settings.
import { icon } from '../../icons.js';
import { escapeHTML as esc, store } from '../../util.js';
import { openDialog } from '../popover.js';
import { describe, money, orderName, percent, price as priceText, sideName, statusName, tone, unitName, when } from './format.js';
import { PaperTicket } from './ticket.js';

const TABS = [['ticket', 'Ticket'], ['positions', 'Positions'], ['orders', 'Orders'], ['history', 'History'], ['results', 'Results'], ['agents', 'Agents'], ['settings', 'Settings']];
const btn = (act, label, id = '', cls = '') => `<button type="button" class="pt-act ${cls}" data-act="${act}" data-id="${esc(id)}">${label}</button>`;
const empty = t => `<p class="pt-empty">${t}</p>`;
const facts = rows => `<dl class="pt-facts">${rows.map(([k, v, t = '']) => `<div><dt>${k}</dt><dd class="${t}">${esc(v)}</dd></div>`).join('')}</dl>`;

export class PaperPanel {
  constructor(dock) {
    this.app = dock.app; this.paper = dock.app.paper.service; this.tab = store.get('paperTab', 'ticket'); this.raf = 0; this.root = null;
    if (!TABS.some(t => t[0] === this.tab)) this.tab = 'ticket';
    this.el = document.createElement('section'); this.el.className = 'panel panel-paper'; this.el.setAttribute('aria-label', 'Paper trading');
    this.el.innerHTML = `<div class="panel-head"><span class="panel-title">Paper trading</span><span class="pt-badge">Simulated</span><span class="sp"></span><button type="button" data-act="close-panel" data-tip="Close panel" aria-label="Close panel">${icon('x', 14, 1.8)}</button></div>
      <div class="pt-lease" role="status" hidden></div><div class="pt-account"></div>
      <div class="pt-tabs" role="tablist" aria-label="Paper trading">${TABS.map(([id, l]) => `<button type="button" role="tab" class="tabbtn" id="pt-tab-${id}" data-tab="${id}" aria-controls="pt-body">${l}</button>`).join('')}</div>
      <div class="pt-body" id="pt-body" role="tabpanel" tabindex="0"><div class="pt-list"></div></div>`;
    this.ticket = new PaperTicket(this.paper); this.el.querySelector('.pt-body').prepend(this.ticket.el);
    this.el.addEventListener('click', e => this.onClick(e));
    this.el.addEventListener('change', e => this.onChange(e));
    this.el.querySelector('.pt-tabs').addEventListener('keydown', e => {
      const k = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!k) return;
      const at = TABS.findIndex(t => t[0] === this.tab); this.setTab(TABS[(at + k + TABS.length) % TABS.length][0]); this.el.querySelector(`[data-tab="${this.tab}"]`).focus(); e.preventDefault();
    });
    this.offs = [this.paper.on('change', () => this.schedule()), this.paper.on('tick', () => this.schedule())];
    this.timer = setInterval(() => this.schedule(), 1000);
  }
  schedule() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); }); }
  setRoot(root) { this.root = root; this.paper.setActive(root, true); this.ticket.setRoot(root); this.render(); }
  destroy() { cancelAnimationFrame(this.raf); clearInterval(this.timer); for (const off of this.offs) off(); this.paper.setActive(this.root, false); this.el.remove(); }
  setTab(id) { this.tab = id; store.set('paperTab', id); this.el.querySelector('.pt-list')._html = null; this.render(); }
  get currency() { return this.paper.engine.instrument(this.root)?.currency || 'USD'; }

  set(sel, html) {
    const n = this.el.querySelector(sel); if (n._html === html) return;
    const a = document.activeElement;
    if (n.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName) && n._html != null) return;   // do not replace a field in use
    const key = n.contains(a) ? [a.dataset.act, a.dataset.id] : null;
    n._html = html; n.innerHTML = html;
    if (key) [...n.querySelectorAll('button')].find(b => b.dataset.act === key[0] && b.dataset.id === key[1])?.focus();
  }
  render() {
    const p = this.paper, s = p.engine.summary(this.currency), wait = p.waiting().length;
    const lease = this.el.querySelector('.pt-lease'); lease.hidden = p.role === 'owner';
    if (!lease.hidden) this.set('.pt-lease', `<span>${esc(p.why())}</span>${p.role === 'viewer' ? btn('take-over', 'Use this tab') : ''}`);
    this.set('.pt-account', facts([['Paper equity', money(s.equity, s.currency)], ['Open', money(s.open, s.currency, { signed: true }), tone(s.open)], ['Buying power', money(s.available, s.currency)]])
      + (p.mode === 'browser' ? '<p class="pt-hint">Kept in this browser only.</p>' : '') + (s.unmarked ? '<p class="pt-hint">A position has no price yet and is left out of equity.</p>' : ''));
    const counts = { positions: Object.keys(p.engine.state.positions).length, orders: p.engine.working().length, agents: wait };
    for (const [id, label] of TABS) { const b = this.el.querySelector(`[data-tab="${id}"]`), t = counts[id] ? `${label} ${counts[id]}` : label; if (b.textContent !== t) b.textContent = t; b.classList.toggle('active', id === this.tab); b.setAttribute('aria-selected', String(id === this.tab)); b.tabIndex = id === this.tab ? 0 : -1; }
    this.el.querySelector('.pt-body').setAttribute('aria-labelledby', 'pt-tab-' + this.tab);
    this.ticket.el.hidden = this.tab !== 'ticket'; this.el.querySelector('.pt-list').hidden = this.tab === 'ticket';
    if (this.tab === 'ticket') this.ticket.update(); else this.set('.pt-list', this[this.tab]());
  }
  dec(root) { return this.paper.engine.instrument(root)?.decimals ?? 2; }
  unit(root, n) { return unitName(this.paper.engine.instrument(root)?.unit || 'contracts', n); }

  positions() {
    const e = this.paper.engine, rows = ['USD', 'INR'].flatMap(c => e.summary(c).positions.map(p => ({ ...p, c })));
    const list = rows.map(p => { const n = Math.abs(p.qty), d = this.dec(p.root); return `<article class="pt-card"><header><strong>${esc(p.symbol)}</strong><span class="${p.qty > 0 ? 'up' : 'down'}">${p.qty > 0 ? 'Long' : 'Short'} ${n} ${this.unit(p.root, n)}</span><b class="${tone(p.pnl)}">${money(p.pnl, p.c, { signed: true })}</b></header>
      <p>Average ${priceText(p.avg, d)}, last ${priceText(p.mark, d)}. Margin ${money(p.margin, p.c)}, estimate.</p><footer>${btn('close', 'Close', p.root)}${n > 1 ? btn('half', 'Close half', p.root) : ''}</footer></article>`; }).join('');
    const accounts = ['USD', 'INR'].map(c => { const s = e.summary(c); return `<h3>${c} paper portfolio</h3>${facts([['Equity', money(s.equity, c)], ['Cash', money(s.cash, c)], ['Realized', money(s.realized, c, { signed: true }), tone(s.realized)], ['Fees paid', money(s.fees, c)], ['Exposure', money(s.exposure, c)], ['Return', percent(s.returnPct, 2), tone(s.returnPct)]])}`; }).join('');
    return (list || empty('No open paper positions.')) + accounts;
  }
  orders() {
    const list = this.paper.engine.working().slice().reverse();
    if (!list.length) return empty('No working paper orders.');
    return btn('cancel-all', 'Cancel all', '', 'wide') + list.map(o => { const d = this.dec(o.root); return `<article class="pt-card"><header><strong>${esc(o.symbol)}</strong><span class="${o.side === 'buy' ? 'up' : 'down'}">${sideName(o.side)} ${o.qty - o.filled} ${esc(orderName(o))}</span></header>
      <p>${[o.stop ? `Trigger ${priceText(o.stop, d)}${o.triggeredAt ? ', triggered' : ''}` : '', o.limit ? `Limit ${priceText(o.limit, d)}` : '', o.filled ? `Filled ${o.filled} of ${o.qty}` : '', o.reduceOnly ? 'Reduce only' : '', o.tif, o.ahead != null ? `About ${Math.round(o.ahead)} ahead in the queue` : '', o.agent ? `Agent ${esc(o.agent)}` : ''].filter(Boolean).join('. ')}</p>
      <footer>${o.stop || o.limit ? btn('edit', 'Change', o.id) : ''}${btn('cancel', 'Cancel', o.id)}</footer></article>`; }).join('');
  }
  history() {
    const s = this.paper.engine.state, tz = this.app.tz, done = s.orders.filter(o => o.status !== 'working').slice(-100).reverse();
    const fills = s.fills.slice(-100).reverse().map(f => `<tr><td>${when(f.ts, tz)}</td><td>${esc(f.symbol)}</td><td class="${f.side === 'buy' ? 'up' : 'down'}">${sideName(f.side)} ${f.qty}</td><td>${priceText(f.price, this.dec(f.root))}</td><td>${money(f.fee, f.currency)}</td></tr>`).join('');
    const ended = done.filter(o => o.status === 'cancelled').map(o => `<li><strong>${esc(o.symbol)} ${sideName(o.side)} ${o.qty} ${esc(orderName(o))}</strong><span>${statusName[o.status]} ${when(o.updatedAt, tz)}. ${esc(o.reason)}</span></li>`).join('');
    return `<h3>Paper fills</h3>${fills ? `<div class="pt-scroll"><table><thead><tr><th>Time</th><th>Symbol</th><th>Side</th><th>Price</th><th>Fee</th></tr></thead><tbody>${fills}</tbody></table></div>` : empty('No paper fills yet.')}<h3>Cancelled orders</h3>${ended ? `<ul class="pt-ended">${ended}</ul>` : empty('None.')}`;
  }
  results() {
    const e = this.paper.engine, c = this.currency, r = e.stats(c), tz = this.app.tz, trades = e.state.trades.filter(t => t.currency === c).slice(-100).reverse();
    return `<h3>${c} paper results, after fees</h3>${facts([['Trades', String(r.trades)], ['Win rate', percent(r.winRate)], ['Profit factor', r.profitFactor == null ? (r.wins ? 'No losses yet' : '—') : r.profitFactor.toFixed(2)], ['Net', money(r.net, c, { signed: true }), tone(r.net)],
      ['Average win', money(r.averageWin, c)], ['Average loss', money(r.averageLoss, c)], ['Largest drawdown', `${money(r.maxDrawdown, c)}, ${percent(r.maxDrawdownPct, 2)}`]])}
      <p class="pt-hint">One trade runs from flat to flat. Drawdown is measured only while a chart tab is open.</p>
      ${trades.map(t => `<article class="pt-card"><header><strong>${esc(t.symbol)}</strong><span>${t.side === 'buy' ? 'Long' : 'Short'} ${t.qty}</span><b class="${tone(t.net)}">${money(t.net, c, { signed: true })}</b></header><p>${priceText(t.entry, this.dec(t.root))} to ${priceText(t.exit, this.dec(t.root))}, closed ${when(t.closedAt, tz)}${t.agent ? `. Agent ${esc(t.agent)}` : ''}</p><label class="pt-field"><span>Note</span><input data-note="${esc(t.id)}" maxlength="500" value="${esc(t.note)}"></label></article>`).join('') || empty('No finished paper trades.')}`;
  }
  agents() {
    const p = this.paper, a = p.engine.state.settings.agent, now = p.now(), tz = this.app.tz;
    if (p.mode === 'browser') return empty('This chart server cannot receive agent orders.');
    const card = x => { const c = p.review(x), i = p.engine.instrument(x.order.root), left = Math.max(0, Math.ceil((x.expiresAt - now) / 60000)); return `<article class="pt-card"><header><strong>${esc(x.order.root)}</strong><span>${esc(describe(x.order, i?.unit, i?.decimals))}</span></header>
      <p>From ${esc(x.agent)}. ${esc(x.reason || 'No reason given.')}</p><p>${[x.order.stopLoss ? `Stop loss ${priceText(x.order.stopLoss, i?.decimals)}` : 'No stop loss', x.order.target ? `target ${priceText(x.order.target, i?.decimals)}` : 'no target', `about ${left} min left`].join(', ')}.</p>
      ${c.ok ? '' : `<p class="pt-warn">${esc(c.reason)}</p>`}${c.ok && c.limitReason && a.mode === 'limits' ? `<p class="pt-warn">Needs your answer: ${esc(c.limitReason)}</p>` : ''}<footer>${btn('accept', 'Accept as paper order', x.id)}${btn('refuse', 'Refuse', x.id)}</footer></article>`; };
    const past = p.proposals.filter(x => x.status !== 'waiting').slice(-50).reverse();
    const mode = { off: 'Agent orders are off.', confirm: 'Agents propose paper orders. Each one waits for your answer.', limits: `Agent orders of up to ${a.maxQty}, at most ${a.maxPerDay} a day, go in on their own. Anything else waits for you.` }[a.mode];
    return `<p class="pt-hint">${mode} Paper only.</p>${p.waiting().map(card).join('') || empty('No agent orders are waiting.')}<h3>Answered</h3>${past.length ? `<ul class="pt-ended">${past.map(x => `<li><strong>${esc(x.order.root)} ${esc(describe(x.order))}</strong><span>${esc(x.agent)}: ${x.status}${x.decidedBy === 'limits' ? ' within limits' : ''}, ${when(x.decidedAt, tz)}</span></li>`).join('')}</ul>` : empty('None.')}`;
  }
  settings() {
    const s = this.paper.engine.state.settings, a = s.agent, c = this.currency, f = s.fees[c], root = this.root, off = this.paper.canTrade ? '' : 'disabled';
    const n = (path, label, v, hint = '') => `<label class="pt-field"><span>${label}</span><input inputmode="decimal" data-set="${path}" value="${esc(v)}" ${off}>${hint ? `<small>${hint}</small>` : ''}</label>`;
    return `<h3>Safety</h3><label class="pt-check"><input type="checkbox" data-set="confirm" ${s.confirm ? 'checked' : ''} ${off}><span>Ask before sending an order</span></label>
      <div class="pt-row">${n('maxContracts', 'Largest order, contracts or lots', s.maxContracts)}${n('maxShares', 'Largest order, shares', s.maxShares)}</div>
      <div class="pt-row">${n('maxOrdersDay', 'Orders a day', s.maxOrdersDay, '0 means no limit')}${n('maxLossDay', 'Loss a day', s.maxLossDay, '0 means no limit')}</div>
      <h3>Costs</h3><div class="pt-row">${n('slippageTicks', 'Slippage, ticks', s.slippageTicks)}${n('maxSlipTicks', 'Cancel beyond, ticks', s.maxSlipTicks, '0 means never')}</div>
      <div class="pt-row">${n(`fees.${c}.perUnit`, `Fee for each unit, ${c}`, f.perUnit)}${n(`fees.${c}.percent`, `Fee, % of value, ${c}`, f.percent)}</div>
      <div class="pt-row">${n(`margin.${root}`, `Margin for ${esc(root)}`, s.margin[root] ?? '', 'Empty uses the percentage')}${n('marginPercent', 'Futures margin, %', s.marginPercent)}</div><p class="pt-hint">Fees and margin are example amounts. Enter your own.</p>
      <h3>Agents</h3><label class="pt-field"><span>Agent paper orders</span><select data-set="agent.mode" ${off}>${[['off', 'Off'], ['confirm', 'Ask me each time'], ['limits', 'Place within limits']].map(([v, l]) => `<option value="${v}" ${v === a.mode ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <div class="pt-row">${n('agent.maxQty', 'Largest size', a.maxQty)}${n('agent.maxPerDay', 'Orders a day', a.maxPerDay)}</div>${n('agent.symbols', 'Allowed symbols', a.symbols.join(', '), 'Empty allows all symbols')}
      <h3>${c} paper account</h3><div class="pt-row"><label class="pt-field"><span>Starting balance</span><input inputmode="decimal" data-balance value="${this.paper.engine.account(c).start}" ${off}></label><button type="button" class="btn pt-size" data-act="reset" ${off}>Start again</button></div>`;
  }

  onChange(e) {
    const t = e.target, p = this.paper;
    if (t.dataset.note) p.setNote(t.dataset.note, t.value);
    else if (t.dataset.set) {
      const path = t.dataset.set.split('.'), raw = t.type === 'checkbox' ? t.checked : path.at(-1) === 'symbols' ? t.value.split(/[\s,]+/) : t.value.trim();
      const patch = {}; let at = patch; path.forEach((k, i) => { at = at[k] = i === path.length - 1 ? raw : {}; });
      const r = p.setSettings(patch); if (!r.ok) p.notify('error', r.reason);
      this.el.querySelector('.pt-list')._html = null; this.render();
    }
  }
  async onClick(e) {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.tab) return this.setTab(b.dataset.tab);
    const { act, id } = b.dataset, p = this.paper; let r;
    if (act === 'close-panel') return this.app.togglePanel('paper', false);
    if (act === 'take-over') return p.takeOver();
    if (act === 'close') r = p.closePosition(id);
    else if (act === 'half') r = p.closePosition(id, { fraction: 0.5 });
    else if (act === 'cancel') r = p.cancel(id);
    else if (act === 'cancel-all') r = p.cancelAll();
    else if (act === 'accept') r = await p.decide(id, true);
    else if (act === 'refuse') r = await p.decide(id, false);
    else if (act === 'edit') return this.edit(id);
    else if (act === 'reset') return this.reset();
    if (r && !r.ok) p.notify('error', r.reason || 'That order is no longer working.');
  }
  edit(id) {
    const o = this.paper.engine.order(id); if (!o) return;
    const d = this.dec(o.root), row = (k, l, v) => `<label class="pt-field"><span>${l}</span><input data-k="${k}" inputmode="decimal" value="${v}"></label>`;
    openDialog((el, close) => {
      el.innerHTML = `<form class="pt-dialog"><h2>Change paper order</h2>${o.stop ? row('stop', 'Trigger price', priceText(o.stop, d)) : ''}${o.limit ? row('limit', 'Limit price', priceText(o.limit, d)) : ''}${row('qty', 'Size', o.qty)}<p class="pt-message" role="alert"></p><div class="dlg-foot"><button type="button" class="btn" data-x>Back</button><button class="btn primary">Save</button></div></form>`;
      el.querySelector('[data-x]').onclick = close;
      el.querySelector('form').onsubmit = ev => { ev.preventDefault(); const patch = {}; for (const i of el.querySelectorAll('[data-k]')) patch[i.dataset.k] = Number(i.value.replace(/,/g, '')); const r = this.paper.modify(id, patch); if (r.ok) close(); else el.querySelector('.pt-message').textContent = r.reason; };
    }, { width: 340, cls: 'card' });
  }
  reset() {
    const c = this.currency, v = Number(this.el.querySelector('[data-balance]').value.replace(/,/g, ''));
    if (!(v > 0)) return this.paper.notify('error', 'Enter a starting balance above zero.');
    openDialog((el, close) => {
      el.innerHTML = `<div class="pt-dialog"><h2>Start the ${c} paper account again?</h2><p>This deletes its paper positions, orders, history and results. It cannot be undone.</p><div class="dlg-foot"><button type="button" class="btn" data-x data-autofocus>Keep it</button><button type="button" class="btn danger" data-y>Start again with ${esc(money(v, c))}</button></div></div>`;
      el.querySelector('[data-x]').onclick = close; el.querySelector('[data-y]').onclick = () => { this.paper.reset(c, v); close(); };
    }, { width: 400, cls: 'card' });
  }
}
