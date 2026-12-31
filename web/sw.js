// Gravity service worker: the app shell (HTML, CSS, fonts, ES modules) is served from a local cache so a reload
// does not pay one tunnel round trip per file. The server marks static files `no-cache` with ETags, so every
// cached file is revalidated in the background once the page has loaded; when anything changed, the cache is
// updated and the page is told (it offers a reload). /api/* and /ws are never touched.
const CACHE = 'gravity-shell-v8.2-holidays';
const SKIP = /^\/(api\/|ws$|dev\/)/;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

const keyOf = (req, url) => (req.mode === 'navigate' ? new URL('/', url).href : url.origin + url.pathname);

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || SKIP.test(url.pathname) || url.pathname === '/sw.js') return;
  if (req.headers.get('cache-control') === 'no-cache' || req.cache === 'no-store' || req.cache === 'reload') return; // hard reload: network
  e.respondWith(serve(req, url));
});

// alert notifications shown through the worker (Android): go back to the open Gravity tab
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(list => list[0]?.focus()));
});

async function serve(req, url) {
  const key = keyOf(req, url);
  const cache = await caches.open(CACHE);
  const hit = await cache.match(key);
  if (hit) { scheduleRevalidate(); return hit; }
  const res = await fetch(req);
  if (res.ok && res.type === 'basic') cache.put(key, res.clone()).catch(() => {});
  return res;
}

// ---- background revalidation (after the page says it has loaded, or 8 s after the first cache hit)
let revalTimer = 0, lastReval = 0, running = false;
function scheduleRevalidate(delay = 8000) {
  if (revalTimer || running || Date.now() - lastReval < 30000) return;
  revalTimer = setTimeout(revalidate, delay);
}
self.addEventListener('message', e => {
  if (!e.data || e.data.type !== 'loaded') return;
  e.waitUntil((async () => {
    // first visit: store what the page loaded (HTTP-cache revalidations, after the page has its data)
    const cache = await caches.open(CACHE);
    const missing = [];
    for (const u of e.data.urls || []) if (!(await cache.match(u))) missing.push(u);
    let i = 0;
    const worker = async () => { while (i < missing.length) { const u = missing[i++]; try { const res = await fetch(u, { credentials: 'same-origin' }); if (res.ok) await cache.put(u, res); } catch { /* skip */ } } };
    await Promise.all([worker(), worker(), worker()]);
    if (missing.length) lastReval = Date.now(); // just fetched: nothing to revalidate yet
    clearTimeout(revalTimer); revalTimer = 0;
    if (Date.now() - lastReval >= 30000 && !running) revalTimer = setTimeout(revalidate, 300);
  })());
});

async function revalidate() {
  revalTimer = 0; running = true; lastReval = Date.now();
  const changed = [];
  try {
    const cache = await caches.open(CACHE);
    const keys = await cache.keys();
    let i = 0;
    const worker = async () => {
      while (i < keys.length) {
        const req = keys[i++];
        try {
          const old = await cache.match(req);
          const res = await fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' });
          if (!res.ok) { if (res.status === 404) await cache.delete(req); continue; }
          const a = old && old.headers.get('etag'), b = res.headers.get('etag');
          let same = a && b ? a === b : false;
          if (!a || !b) same = old ? (await old.clone().text()) === (await res.clone().text()) : false;
          if (!same) { await cache.put(req, res); changed.push(new URL(req.url).pathname); }
        } catch { /* offline: keep the cached copy */ }
      }
    };
    await Promise.all([worker(), worker(), worker()]); // three connections; the rest stay free for the app
  } finally { running = false; }
  if (changed.length) for (const c of await self.clients.matchAll({ type: 'window' })) c.postMessage({ type: 'updated', files: changed });
}
