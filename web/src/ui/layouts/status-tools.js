// Status bar tools for the active chart: date ranges, go to date, and regular against full trading hours.
import { icon } from '../../icons.js';
import { openPopover, toast } from '../popover.js';
import { fmtCrosshairTime, tzLabel } from '../../util.js';
import { RANGES, showRange, goTo, zonedTime, zonedText } from './navigate.js';
import { hoursBlocked, regularHours } from './hours.js';
import { hhmm } from '../../data/nse-hours.js';

const startsAt = (app, ch) => ch.bars.length ? `The oldest candle available is ${fmtCrosshairTime(ch.bars[0].t, app.tz, ch.s.tf)}.` : 'No candles are available.';

export function mountStatusTools(app, host) {
  const el = document.createElement('div'); el.className = 'sb-tools';
  el.innerHTML = `<div class="sb-ranges" role="group" aria-label="Date range">${RANGES.map(r => `<button class="sb-range" data-range="${r.id}" data-tip="${r.tip}">${r.label}</button>`).join('')}</div>
    <button class="sb-btn" data-go data-tip="Go to date" data-kbd="⌥G" aria-label="Go to date">${icon('arrow-right', 15, 1.7)}</button>
    <button class="sb-range" data-hours></button>`;
  el.addEventListener('click', e => {
    const b = e.target.closest('button'), ch = app.active; if (!b || !ch) return;
    if (b.dataset.range) showRange(ch, b.dataset.range, reached => { if (!reached) toast(startsAt(app, ch), 4000); });
    if ('go' in b.dataset) openGoTo(app, b);
    if ('hours' in b.dataset) { ch.setHours(ch.s.hours === 'rth' ? 'eth' : 'rth'); renderStatusTools(app); }
  });
  host.append(el);
}
export function renderStatusTools(app) {
  const b = document.querySelector('#statusbar [data-hours]'), ch = app.active; if (!b || !ch) return;
  const why = hoursBlocked(ch.s.root, ch.s.tf), rth = !why && ch.s.hours === 'rth', text = rth ? 'RTH' : 'ETH';
  const tip = why || (rth ? `Regular hours only, ${regularHours(ch.s.root).map(hhmm).join('–')} New York. Click for the full session.` : 'Full session. Click for regular hours only.');
  if (b.textContent !== text) b.textContent = text;
  if (b.dataset.tip !== tip) { b.dataset.tip = tip; b.setAttribute('aria-label', `${text}. ${tip}`); }
  b.disabled = !!why; b.setAttribute('aria-pressed', String(rth)); b.classList.toggle('on', rth);
}

export function openGoTo(app, anchor) {
  const ch = app.active; if (!ch) return;
  openPopover(anchor, (el, close) => {
    el.classList.add('goto');
    const at = ch.bars.length ? ch.timeAtX(ch.plotW / 2) : Date.now();
    el.innerHTML = `<form><label for="goto-date">Go to date <small>${tzLabel(app.tz, at)}</small></label><input id="goto-date" type="datetime-local" required value="${zonedText(Math.min(at, Date.now()), app.tz)}"><div class="goto-foot"><button type="button" class="btn" data-live>Latest</button><button class="btn primary">Go</button></div></form>`;
    el.querySelector('[data-live]').onclick = () => { close(); ch.scrollToLive(); };
    el.querySelector('form').onsubmit = e => {
      e.preventDefault();
      const t = zonedTime(el.querySelector('input').value, app.tz); if (t == null) return;
      close();
      if (t > Date.now()) { ch.scrollToLive(); toast('That date is in the future, so the chart shows the latest candles.', 3000); return; }
      goTo(ch, { kind: 'date', t }, reached => { if (!reached) toast(startsAt(app, ch) + ' A longer interval reaches further back.', 5000); });
    };
  });
  setTimeout(() => document.getElementById('goto-date')?.focus());
}
