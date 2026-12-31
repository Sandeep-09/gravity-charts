import { SidePanel, setHTML } from './panel-kit.js';
import { escapeHTML as esc, fmtDate, fmtHM, store } from '../util.js';

const topics = {
  Rates: /\b(?:fed|rates?|bond|yield|treasury|inflation|central bank|FOMC|ECB|RBI)\b/i,
  Equities: /\b(?:stocks?|equities|shares?|earnings|Nasdaq|Dow|Sensex|Nifty|S&P)\b/i,
  Commodities: /\b(?:oil|gold|silver|crude|gas|copper|Brent|WTI)\b/i,
  Currencies: /\b(?:fx|forex|dollar|rupee|euro|yen|pound|USD|EUR|JPY|INR|GBP)\b/i,
};
const categories = ['All', 'Major', 'Releases', 'Auctions', 'Expiries', 'Holidays'];
export function matchesFeed(item, filter) {
  if (filter === 'All') return true;
  if (Object.hasOwn(topics, filter)) return topics[filter].test(item.title + ' ' + (item.summary || ''));
  if (filter === 'Major') return ['High', 'Medium'].includes(item.impact);
  const kind = item.impact === 'Holiday' ? 'Holidays' : /auction/i.test(item.title) ? 'Auctions' : /expir(?:y|ation|es)/i.test(item.title) ? 'Expiries' : 'Releases';
  return kind === filter;
}

export function markerRows(chart, items) {
  const { bars, plotW, tfms } = chart;
  if (!bars.length || !(tfms > 0)) return [];
  const rows = [];
  for (const item of items) {
    if (!item.ts || item.ts < bars[0].t || item.ts >= bars.at(-1).t + tfms) continue;
    const x = Math.round(chart.xAtTime(item.ts));
    if (x < 0 || x > plotW || !Number.isFinite(x)) continue;
    if (rows.some(row => Math.abs(row.x - x) < 11)) continue;
    rows.push({ x, item });
  }
  return rows;
}

export class FeedPanel extends SidePanel {
  constructor(dock, id) {
    super(dock, id, id === 'events' ? 'Events' : 'News');
    this.news = id === 'news';
    this.items = [];
    this.headButton('refresh-cw', 'Reload feed', () => this.load());
    const choices = this.news ? ['All', ...Object.keys(topics)] : categories;
    this.body.innerHTML = `<div class="pf-tools"><select aria-label="${this.news ? 'News topic' : 'Event type'}">${choices.map(t => '<option>' + t + '</option>').join('')}</select>
      <label><input type="checkbox"> Chart marks</label></div><div class="pf-list"></div><div class="pf-status" role="status"></div>`;
    this.select = this.body.querySelector('select');
    this.marks = this.body.querySelector('input');
    this.list = this.body.querySelector('.pf-list');
    this.status = this.body.querySelector('.pf-status');
    this.marks.checked = !!store.get(id + 'Marks', !this.news);
    this.marks.onchange = () => { store.set(id + 'Marks', this.marks.checked); this.sync(); };
    this.select.onchange = () => this.render();
    this.list.onclick = e => {
      const ts = e.target.closest('[data-time]')?.dataset.time;
      if (ts) this.app.focusTime(Number(ts));
    };
    this.timers.push(setInterval(() => this.sync(), 350), setInterval(() => this.load(), 300000));
    this.offReplay = this.app.replay.on('change', () => this.schedule());
    this.load();
  }
  async load() {
    if (this.loading) return;
    this.loading = true;
    this.status.textContent = 'Loading…';
    this.controller = new AbortController();
    try {
      const res = await fetch('/api/feeds/' + this.id, { cache: 'no-store', signal: this.controller.signal });
      if (!res.ok) throw new Error();
      const data = await res.json();
      this.items = (this.news ? data.items : data.events) || [];
      const down = data.sources?.filter(s => !s.ok).length || 0;
      this.status.textContent = data.error || (down ? down + ' unavailable sources' : data.fetchedAt ? 'Updated ' + fmtHM(data.fetchedAt, this.app.tz) : '');
    } catch { this.status.textContent = this.items.length ? 'Refresh failed. Showing saved results.' : 'Feed unavailable.'; }
    finally { this.loading = false; this.schedule(); }
  }
  render() {
    const items = this.items.slice();
    const meta = this.sym?.meta;
    if (!this.news && meta?.expiry && meta.provider === 'Dhan') {
      const ts = Date.parse(String(meta.expiry).slice(0, 10) + 'T15:30:00+05:30');
      if (Number.isFinite(ts)) items.push({ ts, title: (meta.tradingSymbol || this.root) + ' expiry', country: 'IN' });
      items.sort((a,b) => a.ts - b.ts);
    }
    const tz = this.app.tz;
    this.rows = items.filter(i => matchesFeed(i, this.select.value) && (!this.app.replay.active || i.ts && i.ts < this.app.replay.cutoff));
    setHTML(this.list, this.rows.map(item => {
      const date = item.ts ? `<button data-time="${Number(item.ts)}" title="Show on chart">${fmtDate(item.ts, tz)} · ${fmtHM(item.ts, tz)}</button>` : '';
      const title = this.news && /^https?:\/\//i.test(item.link) ? `<a href="${esc(item.link)}" target="_blank" rel="noopener noreferrer">${esc(item.title)}</a>` : esc(item.title);
      const label = item.source || [item.country, item.impact].filter(Boolean).join(' · ');
      const details = this.news ? item.summary : [['Actual',item.actual],['Forecast',item.forecast],['Previous',item.previous]].filter(([,v]) => v).map(([k,v]) => k+' '+v).join(' · ');
      return `<article><header>${date}<span>${esc(label)}</span></header><strong>${title}</strong><p>${esc(details || '')}</p></article>`;
    }).join('') || '<p class="sp-empty">No matching items</p>');
    this.sync();
  }
  sync() {
    const ch = this.app.active;
    if (!this.marks.checked || !ch || ch !== this.chart) {
      this.layer?.remove(); this.layer = this.chart = null;
      if (!this.marks.checked || !ch) return;
      this.chart = ch;
      this.layer = document.createElement('div');
      this.layer.className = 'pf-marks pf-' + this.id;
      ch.el.append(this.layer);
      this.layer.onclick = e => { const t = e.target.dataset.time; if (t) this.app.focusTime(+t); };
    }
    this.layer.style.top = (ch.plotH - (this.news ? 32 : 17)) + 'px';
    this.layer.style.left = ch.plotLeft + 'px';
    setHTML(this.layer, markerRows(ch, this.rows || []).map(({ x, item }) =>
      `<button style="left:${x}px" data-time="${Number(item.ts)}" title="${esc(item.title)}" aria-label="${esc(item.title)}"></button>`).join(''));
  }
  destroy() { this.offReplay(); this.controller?.abort(); this.layer?.remove(); super.destroy(); }
}
