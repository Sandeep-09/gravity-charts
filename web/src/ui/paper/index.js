// Paper trading, SIMULATION ONLY. main.js calls mountPaper once; the dock shows PaperPanel; the chart calls the overlay.
import { escapeHTML } from '../../util.js';
import { openDialog, toast } from '../popover.js';
import { hubFeed } from './feed.js';
import { describe, money, price, sideName, tifName } from './format.js';
import { PaperOverlay } from './overlay.js';
import { PaperTrading } from './service.js';

export { PaperPanel } from './panel.js';

function notify(kind, detail) {
  if (kind === 'fill') { const f = detail.fill; toast(`Paper fill: ${sideName(f.side)} ${f.qty} ${escapeHTML(f.symbol)} at ${price(f.price)}`); }
  else if (kind === 'cancel') { if (!detail.order.oco) toast(`Paper order cancelled. ${escapeHTML(detail.order.reason)}`); }
  else toast(escapeHTML(detail), 6000);
}
/** The question before an order goes in. Closing it in any way means no. */
export function askToSend({ order, estimate: x }) {
  return new Promise(done => {
    let yes = false;
    openDialog((el, close) => {
      const rows = [['Order', describe(order, x.unit)], ['Time in force', tifName[order.tif]], ['Stop loss', order.stopLoss ? price(order.stopLoss) : 'None'], ['Target', order.target ? price(order.target) : 'None'], ['Margin, estimate', money(x.margin, x.currency)], ['Fees, estimate', money(x.fees, x.currency)]];
      if (x.risk != null) rows.push(['Loss at stop', money(x.risk, x.currency)]);
      el.innerHTML = `<div class="pt-dialog"><h2>Send this paper order?</h2><p>${escapeHTML(order.root)}, simulated. Nothing goes to a broker.</p><dl class="pt-estimate">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${escapeHTML(v)}</dd></div>`).join('')}</dl><div class="dlg-foot"><button type="button" class="btn" data-x>Back</button><button type="button" class="btn primary" data-y data-autofocus>Send paper order</button></div></div>`;
      el.querySelector('[data-x]').onclick = close; el.querySelector('[data-y]').onclick = () => { yes = true; close(); };
    }, { width: 380, cls: 'card', onClose: () => done(yes) });
  });
}

/** Returns {service, overlay}. redraw() asks the charts to paint again; sound(event) plays for a fill. */
export function mountPaper({ hub, redraw = () => {}, sound = () => {}, feed = hubFeed(hub) }) {
  const tell = (kind, detail) => { notify(kind, detail); if (kind === 'fill') sound(detail); };
  const service = new PaperTrading({ feed, notify: tell, confirm: askToSend }), overlay = new PaperOverlay(service, redraw);
  service.start();
  return { service, overlay };
}
