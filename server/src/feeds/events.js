// W4: economic calendar (this week), cached for 30 minutes.
// Source: the free weekly calendar JSON. The panel groups by day, filters by impact and country,
// and shows a countdown; the chart time axis draws a marker per high-impact event.
export const EVENTS_URL = process.env.GC_EVENTS_URL || 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
const CACHE_MS = 30 * 60e3;
const COUNTRIES = { USD: 'US', EUR: 'EU', GBP: 'UK', JPY: 'JP', AUD: 'AU', CAD: 'CA', CHF: 'CH', CNY: 'CN', NZD: 'NZ' };

export function normalizeImpact(v) {
  const s = String(v || '').toLowerCase();
  if (s.startsWith('high')) return 'High';
  if (s.startsWith('med')) return 'Medium';
  if (s.startsWith('low')) return 'Low';
  if (s.startsWith('hol')) return 'Holiday';
  return 'Low';
}

export function countryOf(v) {
  const s = String(v || '').trim().toUpperCase();
  return COUNTRIES[s] || s.slice(0, 3) || '—';
}

export function normalizeEvent(raw, index = 0) {
  const ts = Date.parse(raw?.date || '');
  const title = String(raw?.title || raw?.event || '').trim();
  if (!title || !Number.isFinite(ts)) return null;
  return {
    id: 'e' + index + '-' + ts.toString(36),
    title: title.slice(0, 200),
    country: countryOf(raw.country),
    currency: String(raw.country || '').toUpperCase().slice(0, 4),
    ts,
    impact: normalizeImpact(raw.impact),
    forecast: raw.forecast == null ? '' : String(raw.forecast).slice(0, 40),
    previous: raw.previous == null ? '' : String(raw.previous).slice(0, 40),
    actual: raw.actual == null ? '' : String(raw.actual).slice(0, 40),
  };
}

export function normalizeEvents(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  list.forEach((raw, i) => { const e = normalizeEvent(raw, i); if (e) out.push(e); });
  const seen = new Set();
  return out
    .filter(e => { const k = e.title + '|' + e.ts + '|' + e.country; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => a.ts - b.ts);
}

export class EventsFeed {
  constructor({ url = EVENTS_URL, fetchImpl = globalThis.fetch, now = () => Date.now(), cacheMs = CACHE_MS } = {}) {
    this.url = url; this.fetchImpl = fetchImpl; this.now = now; this.cacheMs = cacheMs;
    this.cache = null; this.pending = null;
  }

  async get({ force = false } = {}) {
    const now = this.now();
    if (!force && this.cache && now - this.cache.fetchedAt < this.cacheMs) return { ...this.cache, cached: true };
    if (this.pending) return this.pending;
    this.pending = (async () => {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 8000);
      try {
        const res = await this.fetchImpl(this.url, { signal: ctl.signal, headers: { 'User-Agent': 'GravityChart/1.0 (+calendar)', Accept: 'application/json' } });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const events = normalizeEvents(await res.json());
        this.cache = { events, fetchedAt: now, source: this.url };
        return this.cache;
      } catch (e) {
        if (this.cache) return { ...this.cache, cached: true, stale: true, error: String(e.message || e) };
        return { events: [], fetchedAt: now, source: this.url, error: String(e.message || e) };
      } finally { clearTimeout(timer); }
    })().finally(() => { this.pending = null; });
    return this.pending;
  }
}

/** The next event at or after `now` (High impact preferred), for the bottom bar chip. */
export function nextEvent(events, now = Date.now(), { minImpact = 'Medium' } = {}) {
  const rank = { High: 3, Medium: 2, Low: 1, Holiday: 0 };
  const min = rank[minImpact] ?? 0;
  return (events || []).filter(e => e.ts >= now && (rank[e.impact] || 0) >= min).sort((a, b) => a.ts - b.ts)[0] || null;
}
