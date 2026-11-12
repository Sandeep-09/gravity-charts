// Live data shared by the parity indicators (W3).
//
// The indicator library is pure: every compute() gets a plain ctx object. Order-book studies and
// exchange/macro series need data that the chart host does not pass through ctx, so this module keeps
// a small, bounded browser-side cache that the host fills:
//   - parity-live-browser.js forwards `book` / `heat` WebSocket frames from the shared hub;
//   - IndicatorSources (web/src/data/indicator-sources.js) registers itself so REST history
//     (/api/heatmap, /api/profile, /api/ext/*) reuses the same request cache and callbacks.
//
// Node tests and the pure library never need the host: compute() also accepts ctx.book / ctx.heat /
// ctx.profile / ctx.ext, and every reader below simply returns undefined when nothing is attached.

const MAX_BOOK_FRAMES = 2400; // ~4 minutes at 10 frames/second
const MAX_HEAT_COLUMNS = 900;
const MAX_SYMBOLS = 32;
const BOOK_MAX_AGE_MS = 15000;
const clock = () => performance.now();

const live = {
  sources: [],         // every open chart's IndicatorSources, oldest first
  notifyTimer: 0,
  book: new Map(),     // symbol -> { frame, frames: [{t,bids,asks}] }
  heat: new Map(),     // symbol -> [{t,b,a}]
  ext: new Map(),      // arbitrary key -> { at, value }
};

/** Attach a chart's IndicatorSources instance. Returns a detach function. */
export function attachLiveSources(sources) {
  if (!sources) return () => {};
  if (!live.sources.includes(sources)) live.sources.push(sources);
  return () => { live.sources = live.sources.filter(s => s !== sources); };
}

export function detachLiveSources() {
  live.sources = [];
  if (live.notifyTimer) clearTimeout(live.notifyTimer);
  live.notifyTimer = 0;
}

/** Coalesce live pushes so a 10 Hz book stream asks every open chart to redraw at most once a second. */
function scheduleNotify() {
  if (!live.sources.length || live.notifyTimer) return;
  live.notifyTimer = setTimeout(() => {
    live.notifyTimer = 0;
    for (const host of live.sources) {
      try { host.changed?.(); } catch { /* a closed chart must not break the feed */ }
    }
  }, 1000);
  live.notifyTimer?.unref?.();
}

function bucket(map, key, make) {
  let v = map.get(key);
  if (!v) map.set(key, v = make());
  while (map.size > MAX_SYMBOLS) map.delete(map.keys().next().value);
  return v;
}

/** A `book` WebSocket frame: {symbol, ts, bids:[[pt,size,count]], asks:[...]}. */
export function pushBook(frame, receivedAt = clock()) {
  if (!frame?.symbol || !Number.isFinite(frame.ts) || (!Array.isArray(frame.bids) && !Array.isArray(frame.asks))) return;
  const root = frame.symbol;
  const entry = bucket(live.book, root, () => ({ frame: null, frames: [] }));
  if (entry.frame && frame.ts < entry.frame.ts) return;
  entry.receivedAt = receivedAt;
  entry.frame = { ts: frame.ts, bids: frame.bids || [], asks: frame.asks || [] };
  entry.frames.push(entry.frame);
  if (entry.frames.length > MAX_BOOK_FRAMES) entry.frames.splice(0, entry.frames.length - MAX_BOOK_FRAMES);
  scheduleNotify();
}

/** A `heat` WebSocket frame: {symbol, t, b:[[pt,size]], a:[...]} (one column per second). */
export function pushHeat(frame) {
  if (!frame?.symbol || !Number.isFinite(frame.t) || (!Array.isArray(frame.b) && !Array.isArray(frame.a))) return;
  const cols = bucket(live.heat, frame.symbol, () => []);
  const col = { t: frame.t, b: frame.b || [], a: frame.a || [] };
  if (cols.length && col.t <= cols[cols.length - 1].t) {
    const i = cols.findIndex(c => c.t >= col.t);
    if (i < 0) cols.push(col); else if (cols[i].t === col.t) cols[i] = col; else cols.splice(i, 0, col);
  } else cols.push(col);
  if (cols.length > MAX_HEAT_COLUMNS) cols.splice(0, cols.length - MAX_HEAT_COLUMNS);
  scheduleNotify();
}

/**
 * Root of a contract id: "NQZ6" -> "NQ", "EQ:SBIN" -> "EQ:SBIN". The chart may hold the root while the
 * feed frames carry the concrete contract, so both lookups must resolve to the same bucket.
 */
const rootKey = (s) => {
  const m = /^([A-Z]{1,4})[FGHJKMNQUVXZ]\d{1,2}$/.exec(String(s || ''));
  return m ? m[1] : String(s || '');
};

function lookup(map, symbol) {
  if (!symbol) return undefined;
  const exact = map.get(symbol);
  if (exact) return exact;
  const root = rootKey(symbol);
  // An exact contract must never inherit a different delivery month's book.
  if (root !== symbol) return map.get(root);
  let newest, newestTime = -Infinity;
  for (const [key, value] of map) if (rootKey(key) === root) {
    const t = value.frame?.ts ?? value[value.length - 1]?.t ?? -Infinity;
    if (t > newestTime) { newestTime = t; newest = value; }
  }
  return newest;
}

/** Latest live book frame for a symbol (contract or root as sent by the feed). */
export function liveBook(symbol, now = clock()) {
  const entry = lookup(live.book, symbol);
  return entry && now - entry.receivedAt <= BOOK_MAX_AGE_MS ? entry.frame : null;
}

/** Recent live book frames, oldest first. */
export function liveBookFrames(symbol, now = clock()) {
  const entry = lookup(live.book, symbol);
  return entry && now - entry.receivedAt <= BOOK_MAX_AGE_MS ? entry.frames : [];
}

/** Transport loss invalidates live books immediately; retained heat is historical data. */
export function clearLiveBooks() { live.book.clear(); scheduleNotify(); }

/** Recent live heat columns, oldest first. */
export function liveHeatColumns(symbol) {
  return lookup(live.heat, symbol) || [];
}

/**
 * Ask the host for history through its request cache. Returns `{status, value}` or null when no
 * host is attached (Node tests, early page load). `url` is a root-relative path with a query string.
 */
export function requestCached(key, url, ttlMs, timeoutMs = 15000) {
  const host = live.sources.find(s => !s.closed);
  if (!host) return null;
  const entry = host.get(key, url, ttlMs, timeoutMs);
  return { status: entry.status, value: entry.value };
}

const enc = params => new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();

/** Visible-range/session volume profile history from /api/profile. */
export function profileRange(symbol, from, to, va = 0.7, ttlMs = 10000) {
  const url = '/api/profile?' + enc({ symbol, from: Math.round(from), to: Math.round(to), va });
  const r = requestCached(`parity:profile:${symbol}:${Math.round(from)}:${Math.round(to)}:${va}`, url, ttlMs);
  return r ? { status: r.status, value: r.value } : null;
}

/** Book history from /api/heatmap, one column per `resMs`. */
export function heatRange(symbol, from, to, resMs = 1000, ttlMs = 15000) {
  const url = '/api/heatmap?' + enc({ symbol, from: Math.round(from), to: Math.round(to), res: Math.round(resMs) });
  const r = requestCached(`parity:heat:${symbol}:${Math.round(from)}:${Math.round(to)}:${Math.round(resMs)}`, url, ttlMs);
  return r ? { status: r.status, value: r.value } : null;
}

function ext(path, symbol) {
  const url = '/api/ext/' + path + (symbol ? '?' + enc({ symbol }) : '');
  return requestCached('parity:ext:' + path + ':' + (symbol || ''), url, 30 * 60000);
}

/** Cboe daily volatility index (VXN for NQ, GVZ for GC). 6 h server cache. */
export function volIndexSeries(symbol) {
  return ext('volindex', symbol);
}

/** CFTC legacy futures-only net positions, weekly. 24 h server cache. */
export function cotSeries(symbol) {
  return ext('cot', symbol);
}

/** A FRED macro series by id. 24 h server cache. */
export function fredSeries(id) {
  return ext('series?id=' + encodeURIComponent(id), null);
}

/** Open-interest status for this feed (no OI in the CME feed, and CME blocks scripted access). */
export function openInterestSeries(symbol) {
  return ext('openinterest', symbol);
}

/** Clear every cache (tests). */
export function resetLiveData() {
  live.book.clear();
  live.heat.clear();
  live.ext.clear();
  detachLiveSources();
}
