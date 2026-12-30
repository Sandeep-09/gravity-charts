import { SidePanel, download, pickFile, emptyState } from './panel-kit.js';
import { escapeHTML as esc, store, localParts } from '../util.js';
import { TYPES, FIELDS, daysFor, moveDay, monthStart, parseCalendar, forSymbol, typicalMoves } from '../data/world-calendar.js';

const KEY = 'worldCalendar', CHANGED = 'gravity-calendar-change';
const dayName = ['M','T','W','T','F','S','S'];
function today(tz) {
  const {y, mo, d} = localParts(Date.now(), tz);
  return new Date(Date.UTC(y, mo, d)).toISOString().slice(0, 10);
}
const button = (key, label) => `<button type="button" class="sp-btn" data-action="${key}">${label}</button>`;

export class CalendarPanel extends SidePanel {
  constructor(dock, earnings) {
    super(dock, earnings ? 'earnings' : 'world-calendar', earnings ? 'Earnings' : 'World calendar');
    this.earnings = earnings;
    this.day = today(this.app.tz);
    this.body.innerHTML = `<div class="wc-tools">${button('import','Import')}${button('export','Export')}<span class="wc-note">Local data only</span></div>
      <details class="wc-help"><summary>CSV or JSON format</summary>
        <p>Import replaces the calendar shared by both panels in this browser. Files stay on this device. Up to 5,000 records and 5 MB.</p>
        <p>Use CSV headers or a JSON array. Required fields are date (YYYY-MM-DD), type and title. Types are economy, earnings, dividend, ipo and country. Earnings need a symbol. Country data needs a country.</p>
        <p>Optional fields are country, symbol, actual, estimate, movePct, typicalMovePct and source. Moves use percentage points. Dates follow the publisher’s calendar.</p>
        ${button('template','CSV headers')}</details>
      <div class="wc-tools">${earnings ? '<select aria-label="Symbols"><option value="all">All symbols</option><option value="chart">This chart</option></select>' :
        '<select aria-label="Calendar type"><option value="">All types</option>' + Object.entries(TYPES).map(([id,title]) => `<option value="${id}">${title}</option>`).join('') + '</select>'}
        <select aria-label="Country"></select><select aria-label="View"><option value="list">List</option><option value="week">Week</option><option value="month">Month</option></select></div>
      <div class="wc-tools wc-dates">${button('back','‹')}<input type="date" aria-label="Calendar date">${button('next','›')}${button('today','Today')}</div>
      <div class="wc-grid"></div><div role="status" class="wc-status"></div><div class="wc-results"></div>`;
    this.body.classList.add('sp-scroll', 'wc-body');
    [this.scope, this.country, this.view] = this.body.querySelectorAll('select');
    this.date = this.body.querySelector('input');
    this.status = this.body.querySelector('.wc-status');
    this.grid = this.body.querySelector('.wc-grid');
    this.results = this.body.querySelector('.wc-results');
    this.body.onchange = e => {
      if (e.target === this.date && this.date.value) this.day = this.date.value;
      this.selected = null;
      this.render();
    };
    this.body.onclick = e => this.action(e.target.closest('button'));
    this.reload = () => this.load();
    addEventListener(CHANGED, this.reload);
    this.storage = e => { if (e.key === 'gravity.' + KEY || e.key == null) this.load(); };
    addEventListener('storage', this.storage);
    this.load();
  }
  destroy() {
    removeEventListener(CHANGED, this.reload);
    removeEventListener('storage', this.storage);
    super.destroy();
  }
  load() {
    const data = store.get(KEY, null);
    try { this.rows = data ? parseCalendar(JSON.stringify(data.rows)) : []; }
    catch { this.rows = []; }
    this.moves = typicalMoves(this.rows);
    this.saved = this.rows.length ? new Date(data.at).toLocaleDateString() : null;
    const countries = [...new Set(this.rows.map(row => row.country).filter(Boolean))].sort();
    this.country.innerHTML = '<option value="">All countries</option>' + countries.map(c => `<option>${esc(c)}</option>`).join('');
    this.scope.value = this.earnings ? 'all' : '';
    this.view.value = 'list';
    this.selected = null;
    this.render();
  }
  async action(btn) {
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'more') {
      btn.remove();
      this.visible += 150;
      this.results.insertAdjacentHTML('beforeend', this.page());
      return;
    }
    if (action === 'template') return download('calendar.csv', FIELDS.join(',') + '\r\n', 'text/csv');
    if (action === 'export') return download('calendar.json', JSON.stringify(this.rows));
    if (action === 'import') {
      try {
        const text = await pickFile('.csv,.json', 5000000);
        if (text == null || this.destroyed) return;
        const rows = parseCalendar(text);
        if (store.get(KEY, null) && !confirm('Replace the saved local calendar with ' + rows.length + ' records?')) return;
        if (!store.set(KEY, {at:Date.now(), rows})) throw new Error('Could not save locally. The previous calendar is unchanged.');
        dispatchEvent(new Event(CHANGED));
      } catch (e) { this.status.textContent = e.message; }
      return;
    }
    const previous = this.selected;
    this.selected = null;
    if (btn.dataset.day) this.selected = btn.dataset.day === previous ? null : btn.dataset.day;
    else if (action === 'today') this.day = today(this.app.tz);
    else if (action === 'back' || action === 'next') {
      const n = action === 'back' ? -1 : 1;
      this.day = this.view.value === 'month' ? monthStart(this.day, n) : moveDay(this.day, n * 7);
    }
    this.render();
  }
  render() {
    const type = this.earnings ? 'earnings' : this.scope.value;
    const month = this.view.value === 'month', list = this.view.value === 'list';
    const days = daysFor(this.day, month);
    this.date.value = this.day;
    this.date.parentElement.hidden = list;
    this.body.querySelector('[data-action=export]').disabled = !this.rows.length;
    let rows = this.rows.filter(r => (!type || r.type === type) && (!this.country.value || r.country === this.country.value) &&
      (!this.earnings || this.scope.value === 'all' || forSymbol(r, this.root, this.sym?.meta)));
    const counts = new Map();
    for (const row of rows) counts.set(row.date, (counts.get(row.date) || 0) + 1);
    if (!list) rows = rows.filter(r => this.selected ? r.date === this.selected : month ? r.date.startsWith(this.day.slice(0,7)) : days.includes(r.date));
    this.grid.innerHTML = list ? '' : days.map((date,i) => `<button data-day="${date}" aria-label="${date}, ${counts.get(date)||0} records" aria-pressed="${date === this.selected}" ${month && date.slice(0,7) !== this.day.slice(0,7) ? 'disabled' : ''}>${i<7 ? '<small>'+dayName[i]+'</small>' : ''}${Number(date.slice(8))}<b>${counts.get(date)||''}</b></button>`).join('');
    this.status.textContent = this.saved ? rows.length + ' records · imported ' + this.saved : 'No connected calendar provider';
    this.pageRows = rows;
    this.visible = 150;
    this.results.innerHTML = rows.length ? this.page() :
      emptyState(this.saved ? 'No matching records' : 'Import a local calendar', this.saved ? 'Try another period or filter.' : 'Open CSV or JSON format for the required fields.');
  }
  page() {
    const slice = this.pageRows.slice(this.visible-150, this.visible);
    return slice.map(row => this.card(row)).join('') + (this.pageRows.length > this.visible ? button('more','Show more') : '');
  }
  card(row) {
    const move = this.moves.get(row);
    const fields = [['Actual',row.actual],['Estimate',row.estimate]];
    if (row.type === 'earnings') {
      fields.push(['Move', row.movePct == null ? '' : row.movePct + '%']);
      fields.push(['Typical move', move ? Number(move.pct.toFixed(3)) + '%' + (move.count ? ' · median of ' + move.count + ' prior absolute moves' : ' · imported') : '']);
    }
    return `<article><small>${esc([row.date,TYPES[row.type],row.country,row.symbol].filter(Boolean).join(' · '))}</small><h3>${esc(row.title)}</h3>
      <dl>${fields.map(([label,value]) => `<dt>${label}</dt><dd>${esc(value || '—')}</dd>`).join('')}</dl>
      <small>${esc(row.source || 'Source unspecified')}</small></article>`;
  }
}
