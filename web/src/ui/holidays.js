// Trading holidays panel for the right dock. Data comes from GET /api/holidays.
import { icon } from '../icons.js';
import { escapeHTML, isNseSymbol, store } from '../util.js';
import { dateParts, exchangeDate, holidayBadge, longDate, monthName, relativeDay, typeLabel, upcomingRows, yearChoices, yearLoaded, yearRows } from '../data/holidays.js';

const REFRESH_MS = 10 * 60000;

export function renderRow(row, today, relative) {
  const p = dateParts(row.date), past = row.date < today, isToday = row.date === today;
  return `<li class="hol-row${past ? ' past' : ''}${isToday ? ' today' : ''}"${isToday ? ' aria-current="date"' : ''}>
    <time class="hol-date" datetime="${row.date}"><b>${p.day}</b><span>${p.weekday}${relative ? ' · ' + p.month : ''}</span></time>
    <div class="hol-main"><strong>${escapeHTML(row.name)}</strong>${row.weekend ? '' : row.hours.filter(h => h !== 'Closed').map(h => `<span>${escapeHTML(h)}</span>`).join('')}${row.note ? `<span>${escapeHTML(row.note)}</span>` : ''}</div>
    <div class="hol-side"><span class="hol-type ${row.weekend ? 'weekend' : row.type}">${typeLabel(row)}</span>${relative || isToday ? `<span class="hol-when">${relativeDay(today, row.date)}</span>` : ''}</div></li>`;
}

export function renderSource(exchange, year) {
  const block = exchange.years?.[year];
  if (!yearLoaded(exchange, year)) return '';
  const secondary = block.sources.some(s => s.kind === 'secondary');
  const lead = block.status === 'provisional' ? 'Provisional: hours may still change.' : secondary ? 'From published copies of the exchange calendar.' : 'From the exchange circulars.';
  return `<div class="hol-source"><p>${lead}${block.verifiedAt ? ` Checked ${longDate(block.verifiedAt)}.` : ''}</p>${block.note ? `<p>${escapeHTML(block.note)}</p>` : ''}
    ${block.sources.length ? `<ul>${block.sources.map(s => `<li><a href="${escapeHTML(s.url)}" target="_blank" rel="noopener noreferrer">${escapeHTML(s.title)}</a></li>`).join('')}</ul>` : ''}</div>`;
}

const missing = (exchange, year) => `<div class="hol-empty warn"><strong>${escapeHTML(year)} holidays not loaded</strong><span>${escapeHTML(exchange.exchange)} weekday closures for ${escapeHTML(year)} cannot be confirmed until the calendar is added.</span></div>`;

export function renderUpcoming(exchange, today) {
  const rows = upcomingRows(exchange, today), year = today.slice(0, 4), next = String(+year + 1);
  return (yearLoaded(exchange, year) ? '' : missing(exchange, year))
    + (rows.length ? `<ul class="hol-list">${rows.map(row => renderRow(row, today, true)).join('')}</ul>` : yearLoaded(exchange, year) ? '<div class="hol-empty"><strong>No upcoming dates</strong><span>Nothing else is listed in the loaded calendars.</span></div>' : '')
    + (yearLoaded(exchange, next) ? '' : `<p class="hol-foot">${next} dates are not loaded yet.</p>`)
    + renderSource(exchange, rows[0]?.date.slice(0, 4) || year);
}

export function renderYear(exchange, year, today) {
  if (!yearLoaded(exchange, year)) return missing(exchange, year);
  const months = new Map();
  for (const row of yearRows(exchange, year)) { const m = monthName(row.date); if (!months.has(m)) months.set(m, []); months.get(m).push(row); }
  return [...months].map(([month, rows]) => `<section aria-label="${month} ${year}"><h3 class="hol-month">${month}</h3><ul class="hol-list">${rows.map(row => renderRow(row, today, false)).join('')}</ul></section>`).join('') + renderSource(exchange, year);
}

export class HolidaysPanel {
  constructor(dock) {
    this.app = dock.app; this.id = 'holidays'; this.view = store.get('holidayView', 'upcoming'); this.pick = store.get('holidayExchange', null);
    this.el = document.createElement('section'); this.el.className = 'panel panel-holidays'; this.el.setAttribute('aria-label', 'Trading holidays');
    this.el.innerHTML = `<div class="panel-head"><span class="panel-title">Trading holidays</span><span class="sp"></span><button data-act="close" data-tip="Close panel" aria-label="Close panel">${icon('x', 14, 1.8)}</button></div>
      <div class="panel-sub"><div class="hol-group" role="group" aria-label="Exchange" data-g="exchange"></div><span class="sp"></span><div class="hol-group" role="group" aria-label="View" data-g="view"></div></div>
      <div class="hol-now" role="status"></div><div class="hol-years" role="group" aria-label="Year"></div><div class="hol-body" role="region" aria-label="Holiday list" tabindex="0"></div>`;
    this.el.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.act === 'close') return this.app.togglePanel('holidays', false);
      if (b.dataset.act === 'retry') return this.load();
      if (b.dataset.exchange) { this.pick = b.dataset.exchange; this.year = null; store.set('holidayExchange', this.pick); }
      if (b.dataset.view) { this.view = b.dataset.view; store.set('holidayView', this.view); }
      if (b.dataset.year) this.year = b.dataset.year;
      this.render(); this.el.querySelector('.hol-body').scrollTop = 0;
    });
    // One timer covers midnight rollover, warnings and a calendar edited on the server.
    this.timer = setInterval(() => { if (Date.now() - (this.requestedAt || 0) > REFRESH_MS) this.load(); else this.render(); }, 30000);
    this.load();
  }
  async load() {
    this.requestedAt = Date.now(); this.failed = false; if (!this.data) this.render();
    // Imported on use: the hub opens its feed when it loads.
    try { const { API } = await import('../data/hub.js'), data = await API('holidays'); if (!data?.exchanges) throw new Error('Invalid holiday response'); this.data = data; }
    catch { this.failed = true; }
    if (!this.destroyed) this.render();
  }
  setRoot(root) { this.root = root; this.render(); }
  // Rewrites a region only when it changed, and puts focus back on the same control.
  set(selector, html) {
    const node = this.el.querySelector(selector); if (node._html === html) return;
    const active = document.activeElement, key = node.contains(active) && Object.entries(active.dataset || {})[0];
    node._html = html; node.innerHTML = html;
    if (key) [...node.querySelectorAll('button')].find(b => b.dataset[key[0]] === key[1])?.focus();
  }
  render() {
    const exchanges = this.data?.exchanges;
    if (!exchanges) {
      this.set('.hol-body', this.failed ? '<div class="hol-empty"><strong>Holidays unavailable</strong><span>The holiday list could not be loaded.</span><button data-act="retry">Retry</button></div>' : '<div class="hol-empty"><span>Loading holidays…</span></div>');
      return;
    }
    const ids = Object.keys(exchanges), wanted = this.pick || (this.root && !isNseSymbol(this.root) ? 'CME' : 'NSE'), id = ids.includes(wanted) ? wanted : ids[0];
    const exchange = exchanges[id], now = Date.now(), today = exchangeDate(now, exchange.timezone), badge = holidayBadge(exchange, now);
    const button = (kind, value, label, on) => `<button class="tabbtn${on ? ' active' : ''}" data-${kind}="${escapeHTML(value)}" aria-pressed="${on}">${escapeHTML(label)}</button>`;
    this.set('[data-g=exchange]', ids.map(x => button('exchange', x, x, x === id)).join(''));
    this.set('[data-g=view]', button('view', 'upcoming', 'Upcoming', this.view !== 'year') + button('view', 'year', 'Full year', this.view === 'year'));
    const errors = (exchange.warnings || []).filter(w => w.code === 'calendar-error').map(w => `<span class="hol-warn">${escapeHTML(w.message)}</span>`).join('');
    const stale = this.failed ? '<span class="hol-warn">Could not refresh. Showing the last loaded list.</span>' : '';
    this.set('.hol-now', `<i class="hol-dot ${badge.tone}" aria-hidden="true"></i><div><strong>${escapeHTML(badge.text)}</strong><span>${escapeHTML(badge.detail)}</span>${errors}${stale}</div>`);
    const years = yearChoices(exchange, today), year = years.includes(this.year) ? this.year : today.slice(0, 4), full = this.view === 'year';
    this.el.querySelector('.hol-years').classList.toggle('hidden', !full);
    this.set('.hol-years', years.map(y => button('year', y, y, y === year)).join(''));
    this.set('.hol-body', full ? renderYear(exchange, year, today) : renderUpcoming(exchange, today));
  }
  destroy() { this.destroyed = true; clearInterval(this.timer); this.el.remove(); }
}
