// The paper order ticket. Its fields are built once and never re-created, so typing is not lost when prices move.
import { escapeHTML, store } from '../../util.js';
import { FILL_MODEL, sizeFromRisk } from './engine.js';
import { money, price as priceText, sideName, unitName } from './format.js';

const TYPE_OPTIONS = [['market', 'Market'], ['limit', 'Limit'], ['stop', 'Stop market'], ['stop-limit', 'Stop limit'], ['take-limit', 'Take limit'], ['take', 'Take market'], ['scale', 'Scale']];
const TIF_OPTIONS = [['GTC', 'Until cancelled'], ['DAY', 'Day'], ['IOC', 'Immediate or cancel'], ['FOK', 'Fill or kill']];
const QUICK = { contracts: [1, 2, 3, 5, 10], lots: [1, 2, 3, 5, 10], shares: [10, 25, 50, 100, 250] };
const field = (id, label, attrs = '') => `<label class="pt-field" data-f="${id}"><span>${label}</span><input data-in="${id}" inputmode="decimal" autocomplete="off" ${attrs}></label>`;
const options = list => list.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');

export class PaperTicket {
  constructor(paper) {
    this.paper = paper; this.root = null; this.side = 'buy'; this.message = '';
    this.el = document.createElement('form'); this.el.className = 'pt-ticket'; this.el.noValidate = true; this.el.setAttribute('aria-label', 'Paper order');
    this.el.innerHTML = `
      <div class="pt-quote" aria-label="Prices"><span data-o="bid"></span><strong data-o="last"></strong><span data-o="ask"></span></div>
      <div class="pt-seg" role="group" aria-label="Side"><button type="button" data-side="buy">Buy</button><button type="button" data-side="sell">Sell</button></div>
      <div class="pt-row"><label class="pt-field"><span>Order type</span><select data-in="type">${options(TYPE_OPTIONS)}</select></label>
        <label class="pt-field"><span>Time in force</span><select data-in="tif">${options(TIF_OPTIONS)}</select></label></div>
      <div class="pt-row">${field('stop', 'Trigger price')}${field('limit', 'Limit price')}${field('from', 'First price')}${field('to', 'Last price')}${field('count', 'Orders', 'value="3"')}</div>
      <div class="pt-row">${field('qty', 'Size', 'value="1"')}<div class="pt-quick" role="group" aria-label="Quick sizes"></div></div>
      <label class="pt-check" data-f="reduceOnly"><input type="checkbox" data-in="reduceOnly"><span>Reduce only</span></label>
      <div class="pt-row" data-f="exits">${field('stopLoss', 'Stop loss', 'placeholder="None"')}${field('target', 'Target', 'placeholder="None"')}</div>
      <div class="pt-row" data-f="riskrow">${field('risk', 'Risk amount', 'placeholder="Optional"')}<button type="button" class="btn pt-size" data-act="size">Size from risk</button></div>
      ${field('note', 'Note', 'maxlength="500" placeholder="Why this trade" inputmode="text"')}
      <dl class="pt-estimate" data-o="estimate"></dl>
      <p class="pt-message" role="status" data-o="message"></p>
      <button type="submit" class="pt-send" data-o="send"></button>
      <details class="pt-model"><summary>How paper fills work</summary><ul>${FILL_MODEL.map(t => `<li>${escapeHTML(t)}</li>`).join('')}</ul></details>`;
    this.el.addEventListener('submit', e => { e.preventDefault(); this.send(); });
    this.el.addEventListener('input', () => { this.message = ''; this.update(); });
    this.el.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.side) this.side = b.dataset.side;
      else if (b.dataset.qty) this.input('qty').value = b.dataset.qty;
      else if (b.dataset.act === 'size') return this.sizeByRisk();
      else return;
      this.message = ''; this.update();
    });
    this.input('type').addEventListener('change', () => this.prefill());
    this.input('risk').value = store.get('paperRisk', '');
  }
  input(id) { return this.el.querySelector(`[data-in="${id}"]`); }
  out(id) { return this.el.querySelector(`[data-o="${id}"]`); }
  show(id, on) { this.el.querySelector(`[data-f="${id}"]`).hidden = !on; }
  number(id) { const v = this.input(id).value.trim().replace(/,/g, ''); return v === '' ? null : Number(v); }

  setRoot(root) {
    if (this.root === root) return;
    this.root = root; this.message = '';
    for (const id of ['stop', 'limit', 'from', 'to', 'stopLoss', 'target', 'note']) this.input(id).value = '';
    const unit = this.paper.engine.instrument(root)?.unit || 'contracts';
    this.el.querySelector('.pt-quick').innerHTML = (QUICK[unit] || QUICK.contracts).map(n => `<button type="button" data-qty="${n}" aria-label="${n} ${unitName(unit, n)}">${n}</button>`).join('');
    this.prefill(); this.update();
  }
  /** Suggested prices, only for empty fields. */
  prefill() {
    const e = this.paper.engine, i = e.instrument(this.root), mark = e.mark(this.root) ?? this.paper.feed.last?.(this.root);
    if (!i || !mark) return;
    const type = this.input('type').value, dir = this.side === 'buy' ? 1 : -1, put = (id, ticks) => { const n = this.input(id); if (!n.value) n.value = (Math.round(mark / i.tick + ticks) * i.tick).toFixed(i.decimals); };
    if (type.startsWith('stop')) put('stop', 20 * dir);
    if (type.startsWith('take')) put('stop', -20 * dir);
    if (type === 'limit') put('limit', -4 * dir);
    if (type === 'stop-limit') put('limit', 24 * dir);
    if (type === 'take-limit') put('limit', -20 * dir);
    if (type === 'scale') { put('from', -10 * dir); put('to', -50 * dir); }
    this.update();
  }
  request() {
    const type = this.input('type').value, limited = /limit/.test(type), triggered = /stop|take/.test(type), reduceOnly = this.input('reduceOnly').checked;
    const r = { root: this.root, side: this.side, type, qty: this.number('qty'), tif: this.input('tif').value, reduceOnly, note: this.input('note').value };
    if (limited) r.limit = this.number('limit');
    if (triggered) r.stop = this.number('stop');
    if (type === 'scale') r.scale = { from: this.number('from'), to: this.number('to'), count: this.number('count') };
    if (!reduceOnly) { r.target = this.number('target'); r.stopLoss = this.number('stopLoss'); }
    return r;
  }
  sizeByRisk() {
    const e = this.paper.engine, i = e.instrument(this.root), r = this.request(), risk = this.number('risk'), c = e.check({ ...r, qty: 1, target: null });
    const entry = c.ok ? c.estimate.price : e.mark(this.root);
    const s = i && entry && sizeFromRisk({ risk, entry, stop: r.stopLoss, instrument: i, feePerUnit: e.feeFor(this.root, 1, entry), slippageTicks: e.state.settings.slippageTicks });
    if (!s) this.message = 'Enter a risk amount and a stop loss first.';
    else if (s.qty < 1) this.message = `One ${unitName(i.unit, 1)} already risks ${money(s.perUnit, i.currency)}, more than your amount.`;
    else { this.input('qty').value = s.qty; this.message = `${s.qty} ${unitName(i.unit, s.qty)} at ${money(s.perUnit, i.currency)} risk each.`; store.set('paperRisk', String(risk)); }
    this.update();
  }
  async send() {
    if (this.sending || !this.root) return;
    this.sending = true; this.update();
    const r = await this.paper.submit(this.request());
    this.sending = false;
    this.message = r.ok ? `Paper ${r.orders.length > 1 ? r.orders.length + ' orders' : 'order'} placed.` : r.reason;
    this.update(); this.out('send').focus();
  }
  update() {
    if (!this.root) return;
    const e = this.paper.engine, i = e.instrument(this.root), type = this.input('type').value, q = e.quote(this.root), last = e.mark(this.root), set = (id, t) => { const n = this.out(id); if (n.textContent !== t) n.textContent = t; };
    const triggered = /stop|take/.test(type), reduceOnly = this.input('reduceOnly').checked, d = i?.decimals ?? 2;
    for (const [id, on] of Object.entries({ stop: triggered, limit: /limit/.test(type), from: type === 'scale', to: type === 'scale', count: type === 'scale', exits: !reduceOnly, riskrow: !reduceOnly })) this.show(id, on);
    for (const o of this.input('tif').options) o.disabled = (o.value === 'IOC' || o.value === 'FOK') && (triggered || type === 'scale');
    if (this.input('tif').selectedOptions[0]?.disabled) this.input('tif').value = 'GTC';
    for (const b of this.el.querySelectorAll('[data-side]')) b.setAttribute('aria-pressed', String(b.dataset.side === this.side));
    for (const b of this.el.querySelectorAll('[data-qty]')) b.setAttribute('aria-pressed', String(b.dataset.qty === this.input('qty').value));
    set('bid', q.bid == null ? 'No bid' : `Bid ${priceText(q.bid, d)}`); set('ask', q.ask == null ? 'No ask' : `Ask ${priceText(q.ask, d)}`); set('last', last == null ? 'Waiting for a trade' : priceText(last, d));
    const c = e.check(this.request()), rows = [];
    if (c.ok) {
      const x = c.estimate, cur = x.currency;
      rows.push(['Order value', money(x.value, cur)], ['Margin, estimate', money(x.margin, cur)], ['Fees, estimate', money(x.fees, cur)]);
      if (x.risk != null) rows.push(['Loss at stop', money(x.risk, cur)]);
      if (x.reward != null) rows.push(['Gain at target', money(x.reward, cur)]);
    }
    const html = rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${escapeHTML(v)}</dd></div>`).join('');
    if (this.estimateHtml !== html) this.out('estimate').innerHTML = this.estimateHtml = html;
    set('message', this.message || (!this.paper.canTrade ? this.paper.why() : c.ok ? '' : c.reason));
    const b = this.out('send'), n = this.number('qty');
    b.disabled = this.sending || !this.paper.canTrade || !c.ok; b.dataset.side = this.side;
    set('send', `Paper ${sideName(this.side).toLowerCase()}${n > 0 ? ` ${n} ${unitName(i?.unit || 'contracts', n)}` : ''}`);
  }
}
