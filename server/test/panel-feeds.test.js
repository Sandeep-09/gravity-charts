import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFeed, mergeNews, stripHtml, decodeEntities, NewsFeed } from '../src/feeds/news.js';
import { normalizeEvents, nextEvent, normalizeImpact, countryOf, EventsFeed } from '../src/feeds/events.js';
const RSS = `<?xml version="1.0"?><rss><channel>
<item><title>Stocks slip &amp; dollar rises</title><link>https://example.com/a?x=1&amp;y=2</link><pubDate>Wed, 04 Nov 2026 14:00:00 GMT</pubDate><description><![CDATA[<p>Fed <b>day</b></p>]]></description></item>
<item><title><![CDATA[Gold holds gains]]></title><link>https://example.com/b</link><pubDate>Wed, 04 Nov 2026 15:00:00 GMT</pubDate></item>
</channel></rss>`;

test('news parser reads RSS and merges sources newest first', () => {
  assert.equal(decodeEntities('a &amp; b &#8364;'), 'a & b €');
  assert.equal(stripHtml('<p>Fed&nbsp;<b>day</b></p>'), 'Fed day');
  const items = parseFeed(RSS, { id: 'x', name: 'Example' });
  assert.equal(items.length, 2);
  assert.equal(items[0].title, 'Stocks slip & dollar rises');
  assert.equal(items[0].link, 'https://example.com/a?x=1&y=2');
  assert.equal(items[0].summary, 'Fed day');
  assert.equal(items[0].source, 'Example');
  const merged = mergeNews([items, [items[1]]]);
  assert.equal(merged.items.length, 2);
  assert.equal(merged.items[0].title, 'Gold holds gains');
});

test('news feed caches and survives a total outage with the last good list', async () => {
  let calls = 0, mode = 'ok';
  const fetchImpl = async () => {
    calls++;
    if (mode === 'fail') throw new Error('offline');
    return { ok: true, status: 200, text: async () => RSS };
  };
  let now = 1;
  const feed = new NewsFeed({ feeds: [{ id: 'x', name: 'Example', url: 'https://example.com/rss' }], fetchImpl, now: () => now });
  const first = await feed.get();
  assert.equal(first.items.length, 2);
  assert.equal(calls, 1);
  const cached = await feed.get();
  assert.equal(cached.cached, true);
  assert.equal(calls, 1);
  now += 6 * 60e3;
  mode = 'fail';
  const stale = await feed.get();
  assert.equal(stale.cached, true);
  assert.equal(stale.items.length, 2);
  assert.equal(stale.sources[0].ok, false);
});

test('events normalise impacts and countries, and pick the next event', () => {
  assert.equal(normalizeImpact('High Impact Expected'), 'High');
  assert.equal(normalizeImpact('Medium'), 'Medium');
  assert.equal(normalizeImpact('Holiday'), 'Holiday');
  assert.equal(countryOf('USD'), 'US');
  assert.equal(countryOf('eur'), 'EU');
  const events = normalizeEvents([
    { title: 'CPI', country: 'USD', date: '2026-11-04T08:30:00-05:00', impact: 'High', forecast: '3.1%', previous: '3.2%' },
    { title: 'CPI', country: 'USD', date: '2026-11-04T08:30:00-05:00', impact: 'High' },
    { title: '', country: 'USD', date: '2026-11-04T08:30:00-05:00', impact: 'High' },
    { title: 'GDP', country: 'EUR', date: '2026-11-03T05:00:00-05:00', impact: 'Medium' },
  ]);
  assert.equal(events.length, 2);
  assert.equal(events[1].title, 'CPI');
  assert.equal(events[1].country, 'US');
  assert.equal(events[1].forecast, '3.1%');
  const next = nextEvent(events, Date.parse('2026-11-04T00:00:00-05:00'));
  assert.equal(next.title, 'CPI');
  assert.equal(nextEvent(events, Date.parse('2026-11-04T00:00:00-05:00'), { minImpact: 'High' }).title, 'CPI');
});

test('events feed caches and reports an outage without throwing', async () => {
  let calls = 0, fail = false;
  const fetchImpl = async () => {
    calls++;
    if (fail) throw new Error('offline');
    return { ok: true, status: 200, json: async () => [{ title: 'NFP', country: 'USD', date: '2026-11-06T08:30:00-05:00', impact: 'High' }] };
  };
  let now = 1;
  const feed = new EventsFeed({ fetchImpl, now: () => now });
  const a = await feed.get();
  assert.equal(a.events.length, 1);
  now += 60e3;
  assert.equal((await feed.get()).cached, true);
  assert.equal(calls, 1);
  now += 31 * 60e3; fail = true;
  const stale = await feed.get();
  assert.equal(stale.stale, true);
  assert.equal(stale.events.length, 1);
});
