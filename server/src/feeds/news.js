// W4: free news feeds (RSS/Atom), merged and cached for 5 minutes.
// No third-party client: a tiny tolerant parser is enough for headlines, links and times.
export const DEFAULT_NEWS_FEEDS = [
  { id: 'forexlive', name: 'ForexLive', url: 'https://www.forexlive.com/feed/news' },
  { id: 'fxstreet', name: 'FXStreet', url: 'https://www.fxstreet.com/rss/news' },
  { id: 'economy', name: 'Investing.com Economy', url: 'https://www.investing.com/rss/news_14.rss' },
];

const MAX_ITEMS = 120;
const CACHE_MS = 5 * 60e3;

export function configuredFeeds(env = process.env) {
  const raw = env.GC_NEWS_FEEDS;
  if (!raw) return DEFAULT_NEWS_FEEDS;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length) {
      return parsed.map((f, i) => typeof f === 'string'
        ? { id: 'feed' + i, name: hostName(f), url: f }
        : { id: String(f.id || 'feed' + i), name: String(f.name || hostName(f.url)), url: String(f.url) }).filter(f => /^https?:/i.test(f.url));
    }
  } catch { /* fall back to a comma list */ }
  return raw.split(',').map(s => s.trim()).filter(Boolean).map((url, i) => ({ id: 'feed' + i, name: hostName(url), url }));
}

function hostName(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return 'Feed'; }
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”' };
export function decodeEntities(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeChar(+d))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}
function safeChar(n) { try { return String.fromCodePoint(n); } catch { return ''; } }

export function stripHtml(s) {
  // unwrap CDATA first: `<![CDATA[Gold]]>` would otherwise look like one HTML tag
  return decodeEntities(String(s || ''))
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tag(xml, names) {
  for (const n of names) {
    const m = new RegExp(`<${n}(?:\\s[^>]*)?>([\\s\\S]*?)</${n}>`, 'i').exec(xml);
    if (m) return m[1];
  }
  return '';
}

export function parseFeed(xml, source) {
  const items = [];
  const blocks = [...String(xml).matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)].map(m => m[1]);
  if (!blocks.length) blocks.push(...[...String(xml).matchAll(/<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi)].map(m => m[1]));
  for (const b of blocks) {
    const title = stripHtml(tag(b, ['title']));
    if (!title) continue;
    let link = stripHtml(tag(b, ['link']));
    if (!link) { const m = /<link[^>]+href=["']([^"']+)["']/i.exec(b); if (m) link = decodeEntities(m[1]); }
    const dateRaw = stripHtml(tag(b, ['pubDate', 'published', 'updated', 'dc:date']));
    const ts = Date.parse(dateRaw);
    const summary = stripHtml(tag(b, ['description', 'summary', 'content:encoded'])).slice(0, 400);
    items.push({
      id: source.id + ':' + (link || title).slice(0, 180),
      title, link, source: source.name, sourceId: source.id,
      ts: Number.isFinite(ts) ? ts : null,
      summary: summary === title ? '' : summary,
    });
  }
  return items;
}

export function mergeNews(lists, now = Date.now()) {
  const seen = new Set(), out = [];
  for (const list of lists) for (const it of list) {
    const key = it.link || it.title;
    if (seen.has(key)) continue;
    seen.add(key); out.push(it);
  }
  out.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  return { items: out.slice(0, MAX_ITEMS), fetchedAt: now };
}

export class NewsFeed {
  constructor({ feeds = configuredFeeds(), fetchImpl = globalThis.fetch, now = () => Date.now(), cacheMs = CACHE_MS } = {}) {
    this.feeds = feeds; this.fetchImpl = fetchImpl; this.now = now; this.cacheMs = cacheMs;
    this.cache = null; this.pending = null;
  }

  async fetchOne(feed) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 7000);
    try {
      const res = await this.fetchImpl(feed.url, { signal: ctl.signal, headers: { 'User-Agent': 'GravityChart/1.0 (+rss)', Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return { feed, items: parseFeed(await res.text(), feed) };
    } finally { clearTimeout(timer); }
  }

  async get({ force = false } = {}) {
    const now = this.now();
    if (!force && this.cache && now - this.cache.fetchedAt < this.cacheMs) return { ...this.cache, cached: true };
    if (this.pending) return this.pending;
    this.pending = (async () => {
      const settled = await Promise.allSettled(this.feeds.map(f => this.fetchOne(f)));
      const lists = [], sources = [];
      settled.forEach((r, i) => {
        const feed = this.feeds[i];
        if (r.status === 'fulfilled') {
          lists.push(r.value.items);
          sources.push({ id: feed.id, name: feed.name, ok: true, count: r.value.items.length });
        } else sources.push({ id: feed.id, name: feed.name, ok: false, count: 0, error: String(r.reason?.message || r.reason || 'unavailable') });
      });
      const merged = mergeNews(lists, now);
      // keep the previous good list when every feed fails (the panel then shows the error chips)
      if (!merged.items.length && this.cache?.items?.length) return { ...this.cache, cached: true, sources, error: 'Feeds are unavailable; showing the last good list.' };
      this.cache = { ...merged, sources };
      return this.cache;
    })().finally(() => { this.pending = null; });
    return this.pending;
  }
}
