// Deterministic synthetic order-by-order (MBO) data for the mock server (docs/CONTRACT.md v1.6).
// Pure functions with integer tick prices, string order IDs, and zero Math.random().
import { WATCHLIST_PRICES } from './mock-watchlist.mjs';

const DAY = 86400000;
const IST_OFFSET = 19800000;
const DEFAULT_KINDS = ['iceberg', 'sweep', 'order', 'reset'];
const ALL_KINDS = new Set(['iceberg', 'sweep', 'order', 'life', 'reset']);
const FLOW_WINDOWS = [1000, 5000, 30000];
const FLOW_TICKS = 20;
const MAX_EVENTS_LIMIT = 20000;
const DEFAULT_EVENTS_LIMIT = 2000;
const MAX_FLOW_COLS = 2000;
const FLOW_RES_STEP = 10000;
const EVENT_BUCKET_MS = 60000;
const RESET_REASONS = ['gap', 'reconnect', 'snapshot', 'crossed-snapshot'];

// ---------------------------------------------------------------- deterministic hashes
function hashStr(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function hash3(a, b, c) {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(c | 0, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function hashInt(a, b, c, lo, hi) {
  return lo + Math.floor(hash3(a, b, c) * (hi - lo + 1));
}

// ---------------------------------------------------------------- capabilities & symbol resolution
export function makeTools(mode) {
  if (mode === 'exact') {
    return {
      icebergs: { mode: 'exact', reason: 'CME order-by-order feed shows individual resting orders and refills.' },
      sweeps: { mode: 'exact', reason: 'CME order-by-order feed includes aggressor IDs across price levels.' },
      flow: { mode: 'exact', reason: 'CME order-by-order feed tracks exact resting adds and pulls.' },
      orders: { mode: 'exact', reason: 'CME order-by-order feed joins fills by aggressor ID.' },
    };
  }
  if (mode === 'estimate') {
    return {
      icebergs: { mode: 'estimate', reason: 'NSE feed exposes sizes per price only; refills are inferred.' },
      sweeps: { mode: 'estimate', reason: 'NSE feed lacks aggressor IDs; sweeps are estimated from prints.' },
      flow: { mode: 'estimate', reason: 'NSE feed lacks order IDs; pulling and stacking are estimated.' },
      orders: { mode: 'unavailable', reason: 'Order-by-order aggressor IDs are not provided by the NSE feed.' },
    };
  }
  const reason = 'Order-by-order data is unavailable for this symbol.';
  return {
    icebergs: { mode: 'unavailable', reason },
    sweeps: { mode: 'unavailable', reason },
    flow: { mode: 'unavailable', reason },
    orders: { mode: 'unavailable', reason },
  };
}

function makeIndexTools(reason) {
  return {
    icebergs: { mode: 'unavailable', reason },
    sweeps: { mode: 'unavailable', reason },
    flow: { mode: 'unavailable', reason },
    orders: { mode: 'unavailable', reason },
  };
}

function nseSessionStart(ts) {
  const local = ts + IST_OFFSET;
  let open = Math.floor(local / DAY) * DAY + (9 * 60 + 15) * 60000;
  if (local < open) open -= DAY;
  return open - IST_OFFSET;
}

const INDEX_SYMBOLS = new Set(['NIFTY_SPOT', 'BANKNIFTY_SPOT', 'FINNIFTY_SPOT', 'NIFTY50', 'NIFTY_50', 'SENSEX', 'INDIAVIX']);
const NSE_FUT_BASES = {
  NIFTY: { contract: 'NIFTYV6', tick: 0.1, decimals: 1, basePrice: 24500 },
  BANKNIFTY: { contract: 'BANKNIFTYV6', tick: 0.05, decimals: 2, basePrice: 52000 },
  FINNIFTY: { contract: 'FINNIFTYV6', tick: 0.05, decimals: 2, basePrice: 23500 },
};

/**
 * Resolve any requested symbol into an MBO descriptor:
 *  - CME NQ, GC -> mode "exact"
 *  - NSE futures & stocks (NIFTY, BANKNIFTY, FINNIFTY, FUT:*, EQ:*) -> mode "estimate"
 *  - Index or unknown symbol -> mode "unavailable"
 */
export function resolveMboSymbol(raw, markets) {
  const sym = raw == null || String(raw).trim() === '' ? 'NQ' : String(raw).trim().toUpperCase();

  for (const m of Object.values(markets)) {
    if (sym === m.root || sym === m.symbol) {
      return {
        symbol: m.symbol,
        root: m.root,
        exchange: m.exchange,
        tick: m.tick,
        decimals: m.decimals,
        mode: 'exact',
        reason: null,
        tools: makeTools('exact'),
        seed: hashStr(m.symbol),
        market: m,
        isNse: false,
      };
    }
  }

  if (INDEX_SYMBOLS.has(sym) || /_SPOT$/.test(sym)) {
    const reason = 'Index symbols carry price only; order-by-order data is unavailable.';
    return {
      symbol: sym,
      root: sym,
      exchange: 'NSE',
      tick: 0.05,
      decimals: 2,
      mode: 'unavailable',
      reason,
      tools: makeIndexTools(reason),
      seed: hashStr(sym),
      market: null,
      isNse: true,
    };
  }

  const futMatch = /^(NIFTY|BANKNIFTY|FINNIFTY)([FGHJKMNQUVXZ]\d{1,2})?$/.exec(sym);
  if (futMatch) {
    const root = futMatch[1];
    const cfg = NSE_FUT_BASES[root];
    const contract = futMatch[2] ? sym : cfg.contract;
    return {
      symbol: contract,
      root,
      exchange: 'NSE',
      tick: cfg.tick,
      decimals: cfg.decimals,
      basePt: Math.round(cfg.basePrice / cfg.tick),
      mode: 'estimate',
      reason: null,
      tools: makeTools('estimate'),
      seed: hashStr(contract),
      market: null,
      isNse: true,
    };
  }

  const eqFutMatch = /^(EQ|FUT):([^\s:]+)$/.exec(sym);
  if (eqFutMatch) {
    const underlying = eqFutMatch[2];
    const seed = hashStr(sym);
    const basePrice = WATCHLIST_PRICES[underlying] ?? (250 + (seed % 3200));
    const tick = 0.05;
    return {
      symbol: sym,
      root: sym,
      exchange: 'NSE',
      tick,
      decimals: 2,
      basePt: Math.round(basePrice / tick),
      mode: 'estimate',
      reason: null,
      tools: makeTools('estimate'),
      seed,
      market: null,
      isNse: true,
    };
  }

  const reason = 'Order-by-order data is unavailable for this symbol.';
  return {
    symbol: sym,
    root: sym,
    exchange: null,
    tick: null,
    decimals: null,
    mode: 'unavailable',
    reason,
    tools: makeTools('unavailable'),
    seed: hashStr(sym),
    market: null,
    isNse: false,
  };
}

export function mboCapabilities(info) {
  return { symbol: info.symbol, mode: info.mode, tools: info.tools };
}

export function mboSessionStart(info, ts, cmeSessionStart) {
  return info.isNse ? nseSessionStart(ts) : cmeSessionStart(ts);
}

export function mboMidAt(info, ts) {
  if (info.market) return info.market.priceAt(ts);
  const bucket = Math.floor(ts / 60000);
  const drift = Math.round(Math.sin((bucket + info.seed % 97) / 19) * 12) + Math.round(Math.cos(bucket / 43) * 6);
  return info.basePt + drift;
}

export function mboLastReset(info, now, cmeSessionStart) {
  return { t: mboSessionStart(info, now, cmeSessionStart), reason: 'start' };
}

// ---------------------------------------------------------------- events
function eventForBucket(info, bucketIdx, cmeSessionStart) {
  const t = bucketIdx * EVENT_BUCKET_MS;
  const seed = info.seed;
  const slot = ((bucketIdx % 6) + 6) % 6;
  const mid = mboMidAt(info, t);
  const est = info.mode === 'estimate';
  const tag = info.symbol;
  const stamp = ev => (est ? { ...ev, estimate: true } : ev);

  if (slot === 0) {
    // Iceberg
    const side = hash3(seed, bucketIdx, 1) < 0.5 ? 1 : -1;
    const pt = mid + side * -hashInt(seed, bucketIdx, 2, 0, 6);
    const dur = hashInt(seed, bucketIdx, 3, 12000, 48000);
    const refills = hashInt(seed, bucketIdx, 4, 2, 7);
    const shown = hashInt(seed, bucketIdx, 5, info.root === 'GC' ? 5 : 10, info.root === 'GC' ? 20 : 35);
    const hidden = shown * refills + hashInt(seed, bucketIdx, 6, 4, 25);
    const size = shown + hidden;
    let status, conf, oid, active;
    if (est) {
      status = 'possible';
      conf = +(0.45 + hash3(seed, bucketIdx, 7) * 0.25).toFixed(2);
      oid = null;
      active = false;
    } else if (hash3(seed, bucketIdx, 8) < 0.65) {
      status = 'confirmed';
      conf = +(0.82 + hash3(seed, bucketIdx, 7) * 0.16).toFixed(2);
      oid = `ord-${seed % 100000}-${bucketIdx}`;
      active = hash3(seed, bucketIdx, 9) < 0.35;
    } else {
      status = 'likely';
      conf = +(0.58 + hash3(seed, bucketIdx, 7) * 0.22).toFixed(2);
      oid = null;
      active = false;
    }
    return [stamp({
      k: 'iceberg',
      id: `ice-${tag}-${bucketIdx}`,
      t,
      t2: t + dur,
      side,
      pt,
      status,
      refills,
      shown,
      size,
      hidden,
      conf,
      active,
      oid,
    })];
  }

  if (slot === 1) {
    // Sweep
    const side = hash3(seed, bucketIdx, 11) < 0.5 ? 1 : -1;
    const span = hashInt(seed, bucketIdx, 12, 2, 6);
    const pt = mid;
    const pt2 = pt + side * span;
    const prices = span + 1;
    const fills = prices + hashInt(seed, bucketIdx, 13, 1, 5);
    const size = hashInt(seed, bucketIdx, 14, info.root === 'GC' ? 22 : 35, info.root === 'GC' ? 120 : 210);
    const dur = hashInt(seed, bucketIdx, 15, 20, 120);
    const agg = est ? null : `agg-${seed % 100000}-${bucketIdx}`;
    return [stamp({
      k: 'sweep',
      id: `swp-${tag}-${bucketIdx}`,
      t,
      t2: t + dur,
      side,
      pt,
      pt2,
      prices,
      size,
      fills,
      agg,
    })];
  }

  if (slot === 2) {
    // Order (joined fills) — exact CME symbols only; NSE has orders unavailable
    if (est) {
      const side = hash3(seed, bucketIdx, 21) < 0.5 ? 1 : -1;
      const span = hashInt(seed, bucketIdx, 22, 1, 4);
      const pt = mid;
      const pt2 = pt + side * span;
      return [stamp({
        k: 'sweep',
        id: `swp-${tag}-${bucketIdx}`,
        t,
        t2: t + hashInt(seed, bucketIdx, 23, 30, 180),
        side,
        pt,
        pt2,
        prices: span + 1,
        size: hashInt(seed, bucketIdx, 24, 30, 150),
        fills: span + 2,
        agg: null,
      })];
    }
    const side = hash3(seed, bucketIdx, 21) < 0.5 ? 1 : -1;
    const span = hashInt(seed, bucketIdx, 22, 1, 5);
    const pt = mid;
    const pt2 = pt + side * span;
    const vwapPt = pt + side * Math.floor(span / 2);
    const iceberg = hashInt(seed, bucketIdx, 23, 10, 60);
    const ordinary = hashInt(seed, bucketIdx, 24, 30, 160);
    const size = iceberg + ordinary;
    const hidden = Math.min(iceberg, Math.max(0, iceberg - hashInt(seed, bucketIdx, 25, 0, 8)));
    const fills = span + hashInt(seed, bucketIdx, 26, 2, 7);
    const agg = `agg-${seed % 100000}-${bucketIdx}`;
    return [{
      k: 'order',
      id: `ordev-${tag}-${bucketIdx}`,
      t,
      t2: t + hashInt(seed, bucketIdx, 27, 40, 260),
      side,
      pt,
      pt2,
      vwapPt,
      size,
      fills,
      iceberg,
      ordinary,
      hidden,
      agg,
    }];
  }

  if (slot === 3) {
    // Order life event (excluded by default unless kinds includes "life")
    const whats = ['added', 'resized', 'traded', 'pulled'];
    const what = whats[hashInt(seed, bucketIdx, 31, 0, 3)];
    const side = hash3(seed, bucketIdx, 32) < 0.5 ? 1 : -1;
    const pt = mid + side * -hashInt(seed, bucketIdx, 33, 1, 10);
    const size = hashInt(seed, bucketIdx, 34, 25, 120);
    const left = what === 'pulled' ? 0 : what === 'traded' ? hashInt(seed, bucketIdx, 35, 0, size - 1) : size;
    const age = hash3(seed, bucketIdx, 36) < 0.2 ? null : hashInt(seed, bucketIdx, 37, 250, 90000);
    const oid = est ? null : `oid-${seed % 100000}-${bucketIdx}`;
    return [stamp({
      k: 'life',
      id: `life-${tag}-${bucketIdx}`,
      t,
      t2: t,
      side,
      pt,
      size,
      what,
      oid,
      left,
      age,
    })];
  }

  if (slot === 4) {
    // Second iceberg (so filters on status/conf/size have rich material)
    const side = hash3(seed, bucketIdx, 41) < 0.5 ? 1 : -1;
    const pt = mid + side * -hashInt(seed, bucketIdx, 42, 0, 5);
    const refills = hashInt(seed, bucketIdx, 43, 3, 9);
    const shown = hashInt(seed, bucketIdx, 44, info.root === 'GC' ? 6 : 12, info.root === 'GC' ? 24 : 40);
    const hidden = shown * refills;
    const size = shown + hidden;
    const status = est ? 'possible' : 'confirmed';
    const conf = est
      ? +(0.55 + hash3(seed, bucketIdx, 45) * 0.2).toFixed(2)
      : +(0.86 + hash3(seed, bucketIdx, 45) * 0.12).toFixed(2);
    return [stamp({
      k: 'iceberg',
      id: `ice-${tag}-${bucketIdx}`,
      t,
      t2: t + hashInt(seed, bucketIdx, 46, 8000, 36000),
      side,
      pt,
      status,
      refills,
      shown,
      size,
      hidden,
      conf,
      active: false,
      oid: status === 'confirmed' ? `ord-${seed % 100000}-${bucketIdx}` : null,
    })];
  }

  // slot === 5: occasional reset, otherwise a sweep + life pair
  if (bucketIdx % 30 === 5) {
    const ss = mboSessionStart(info, t, cmeSessionStart);
    const reason = t <= ss + EVENT_BUCKET_MS ? 'start' : RESET_REASONS[hashInt(seed, bucketIdx, 51, 0, RESET_REASONS.length - 1)];
    return [stamp({
      k: 'reset',
      id: `rst-${tag}-${bucketIdx}`,
      t,
      t2: t,
      reason,
    })];
  }

  const side = hash3(seed, bucketIdx, 52) < 0.5 ? 1 : -1;
  const span = hashInt(seed, bucketIdx, 53, 1, 4);
  return [stamp({
    k: 'sweep',
    id: `swp-${tag}-${bucketIdx}`,
    t,
    t2: t + hashInt(seed, bucketIdx, 54, 15, 95),
    side,
    pt: mid,
    pt2: mid + side * span,
    prices: span + 1,
    size: hashInt(seed, bucketIdx, 55, info.root === 'GC' ? 20 : 30, info.root === 'GC' ? 95 : 170),
    fills: span + hashInt(seed, bucketIdx, 56, 1, 4),
    agg: est ? null : `agg-${seed % 100000}-${bucketIdx}`,
  })];
}

function parseKinds(raw) {
  if (raw == null || String(raw).trim() === '') return new Set(DEFAULT_KINDS);
  return new Set(
    String(raw)
      .split(',')
      .map(s => s.trim().toLowerCase())
      .filter(s => ALL_KINDS.has(s)),
  );
}

function parseOptionalNumber(raw) {
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

export function parseEventsQuery(q, info, now, cmeSessionStart) {
  const toRaw = parseOptionalNumber(q.to);
  const to = toRaw != null ? toRaw : now;
  const fromRaw = parseOptionalNumber(q.from);
  const from = fromRaw != null ? fromRaw : mboSessionStart(info, to, cmeSessionStart);
  const kinds = parseKinds(q.kinds);
  const minConf = parseOptionalNumber(q.minConf);
  const minSize = parseOptionalNumber(q.minSize);
  const limitRaw = parseOptionalNumber(q.limit);
  const limit = limitRaw == null ? DEFAULT_EVENTS_LIMIT : Math.max(0, Math.min(MAX_EVENTS_LIMIT, Math.floor(limitRaw)));
  return { from, to, kinds, minConf, minSize, limit };
}

function matchesFilter(ev, opts) {
  if (!opts.kinds.has(ev.k)) return false;
  if (opts.minConf != null && ev.k === 'iceberg' && ev.conf < opts.minConf) return false;
  if (opts.minSize != null && ev.k !== 'reset' && ev.size < opts.minSize) return false;
  return true;
}

export function mboEvents(info, q, now, cmeSessionStart) {
  const opts = parseEventsQuery(q, info, now, cmeSessionStart);
  if (info.mode === 'unavailable') {
    return {
      symbol: info.symbol,
      tick: info.tick,
      mode: 'unavailable',
      reason: info.reason,
      from: opts.from,
      to: opts.to,
      events: [],
      truncated: false,
    };
  }
  if (opts.from > opts.to || opts.kinds.size === 0) {
    return {
      symbol: info.symbol,
      tick: info.tick,
      mode: info.mode,
      from: opts.from,
      to: opts.to,
      events: [],
      truncated: false,
    };
  }

  // Always include the deterministic session-start reset if it touches [from, to].
  const sessionResetT = mboSessionStart(info, opts.to, cmeSessionStart);
  const sessionReset = (sessionResetT >= opts.from && sessionResetT <= opts.to)
    ? (info.mode === 'estimate'
      ? { k: 'reset', id: `rst-${info.symbol}-session-${sessionResetT}`, t: sessionResetT, t2: sessionResetT, reason: 'start', estimate: true }
      : { k: 'reset', id: `rst-${info.symbol}-session-${sessionResetT}`, t: sessionResetT, t2: sessionResetT, reason: 'start' })
    : null;

  // Walk backwards from `to` so we never scan unbounded history; stop at limit + 1 matches.
  // An event starting up to one bucket before `from` can still have t2 >= from.
  const firstBucket = Math.floor((opts.from - EVENT_BUCKET_MS) / EVENT_BUCKET_MS);
  const lastBucket = Math.floor(opts.to / EVENT_BUCKET_MS);
  const collected = [];
  let truncated = false;
  let pushedSessionReset = false;

  const tryPush = ev => {
    if (ev.t2 < opts.from || ev.t > opts.to) return;
    if (!matchesFilter(ev, opts)) return;
    if (collected.length >= opts.limit) {
      truncated = true;
      return;
    }
    collected.push(ev);
  };

  for (let b = lastBucket; b >= firstBucket; b--) {
    if (truncated) break;
    if (sessionReset && !pushedSessionReset && b * EVENT_BUCKET_MS < sessionReset.t) {
      tryPush(sessionReset);
      pushedSessionReset = true;
      if (truncated) break;
    }
    const batch = eventForBucket(info, b, cmeSessionStart);
    for (let i = batch.length - 1; i >= 0; i--) {
      if (sessionReset && batch[i].k === 'reset' && batch[i].t === sessionReset.t) continue;
      tryPush(batch[i]);
      if (truncated) break;
    }
  }
  if (sessionReset && !pushedSessionReset && !truncated) tryPush(sessionReset);

  collected.reverse();
  collected.sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  return {
    symbol: info.symbol,
    tick: info.tick,
    mode: info.mode,
    from: opts.from,
    to: opts.to,
    events: collected,
    truncated,
  };
}

// ---------------------------------------------------------------- pulling & stacking (flow)
function flowRow(seed, pt, slotSec) {
  const a1 = hashInt(seed, pt, slotSec * 7 + 1, 0, 14);
  const p1 = hashInt(seed, pt, slotSec * 7 + 2, 0, 12);
  const a5 = a1 + hashInt(seed, pt, slotSec * 7 + 3, 2, 28);
  const p5 = p1 + hashInt(seed, pt, slotSec * 7 + 4, 2, 24);
  const a30 = a5 + hashInt(seed, pt, slotSec * 7 + 5, 8, 80);
  const p30 = p5 + hashInt(seed, pt, slotSec * 7 + 6, 8, 72);
  return [pt, a1, p1, a5, p5, a30, p30];
}

export function mboFlow(info, now) {
  const t = Math.floor(now / 1000) * 1000;
  if (info.mode === 'unavailable') {
    return {
      symbol: info.symbol,
      tick: info.tick,
      mode: 'unavailable',
      reason: info.reason,
      t,
      windows: [...FLOW_WINDOWS],
      b: [],
      a: [],
    };
  }
  const mid = mboMidAt(info, t);
  const slotSec = Math.floor(t / 1000);
  const b = [];
  const a = [];
  for (let k = 0; k < FLOW_TICKS; k++) {
    b.push(flowRow(info.seed, mid - k, slotSec));
    a.push(flowRow(info.seed, mid + 1 + k, slotSec));
  }
  return {
    symbol: info.symbol,
    tick: info.tick,
    mode: info.mode,
    t,
    windows: [...FLOW_WINDOWS],
    b,
    a,
  };
}

export function mboFlowHistory(info, q, now) {
  const rawRes = parseOptionalNumber(q.res);
  const res = rawRes != null && rawRes >= FLOW_RES_STEP
    ? Math.round(rawRes / FLOW_RES_STEP) * FLOW_RES_STEP
    : FLOW_RES_STEP;
  if (info.mode === 'unavailable') {
    return {
      symbol: info.symbol,
      tick: info.tick,
      mode: 'unavailable',
      reason: info.reason,
      res,
      cols: [],
    };
  }
  const toRaw = parseOptionalNumber(q.to);
  const to = toRaw != null ? toRaw : now;
  const fromRaw = parseOptionalNumber(q.from);
  const from = fromRaw != null ? fromRaw : to - 600000;
  const lo = parseOptionalNumber(q.lo);
  const hi = parseOptionalNumber(q.hi);
  if (from > to) return { symbol: info.symbol, tick: info.tick, mode: info.mode, res, cols: [] };

  const endT = Math.floor(to / res) * res;
  let startT = Math.floor(from / res) * res;
  const minStartT = endT - (MAX_FLOW_COLS - 1) * res;
  if (startT < minStartT) startT = minStartT;

  const cols = [];
  for (let t = startT; t <= endT; t += res) {
    const mid = mboMidAt(info, t);
    const slot = Math.floor(t / res);
    const b = [];
    const a = [];
    for (let k = 0; k < FLOW_TICKS; k++) {
      const bp = mid - k;
      if ((lo == null || bp >= lo) && (hi == null || bp <= hi)) {
        b.push([bp, hashInt(info.seed, bp, slot * 5 + 1, 0, 50), hashInt(info.seed, bp, slot * 5 + 2, 0, 45)]);
      }
      const ap = mid + 1 + k;
      if ((lo == null || ap >= lo) && (hi == null || ap <= hi)) {
        a.push([ap, hashInt(info.seed, ap, slot * 5 + 3, 0, 50), hashInt(info.seed, ap, slot * 5 + 4, 0, 45)]);
      }
    }
    cols.push({ t, b, a });
  }
  return { symbol: info.symbol, tick: info.tick, mode: info.mode, res, cols };
}

// ---------------------------------------------------------------- settings & status
export function mboSettings(info) {
  if (info.mode === 'unavailable') {
    return { symbol: info.symbol, mode: 'unavailable', reason: info.reason };
  }
  const gc = info.root === 'GC';
  return {
    symbol: info.symbol,
    mode: info.mode,
    icebergMinRefills: 2,
    icebergMinHidden: gc ? 5 : 10,
    icebergMinConf: 0.7,
    sweepMinSize: gc ? 20 : 30,
    sweepMinPrices: 2,
    sweepWindowMs: 100,
    orderMinSize: info.mode === 'exact' ? (gc ? 30 : 50) : null,
    lifeMinSize: gc ? 20 : 25,
    flowTicks: FLOW_TICKS,
    matchMs: 50,
    estMatchMs: 250,
  };
}

export function mboStatus(markets, now, cmeSessionStart) {
  const symbols = {};
  let totalOrdersHeld = 0;
  let totalResets = 0;
  for (const m of Object.values(markets)) {
    const ordersHeld = m.root === 'NQ' ? 260 : 160;
    const resets = 1;
    totalOrdersHeld += ordersHeld;
    totalResets += resets;
    symbols[m.root] = {
      symbol: m.symbol,
      mode: 'exact',
      ready: true,
      seqGaps: 0,
      duplicates: 0,
      resets,
      ordersHeld,
      readLagMs: m.root === 'NQ' ? 4 : 3,
      storageQueue: 0,
      lastReset: { t: cmeSessionStart(now), reason: 'start' },
    };
  }
  return {
    ok: true,
    mock: true,
    ready: true,
    serverTime: now,
    seqGaps: 0,
    duplicates: 0,
    resets: totalResets,
    ordersHeld: totalOrdersHeld,
    readLagMs: 4,
    storageQueue: 0,
    memoryMB: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10,
    symbols,
  };
}

// ---------------------------------------------------------------- WebSocket channel helpers
export function mboInitialFrame(info, now, cmeSessionStart) {
  if (info.mode === 'unavailable') {
    return {
      ch: 'mbo',
      symbol: info.symbol,
      mode: 'unavailable',
      tools: info.tools,
    };
  }
  const flow = mboFlow(info, now);
  return {
    ch: 'mbo',
    symbol: info.symbol,
    full: true,
    mode: info.mode,
    tools: info.tools,
    ready: true,
    lastReset: mboLastReset(info, now, cmeSessionStart),
    flow: { t: flow.t, windows: flow.windows, b: flow.b, a: flow.a },
  };
}

export function mboFlowFrame(info, now) {
  const flow = mboFlow(info, now);
  return {
    ch: 'mbo',
    symbol: info.symbol,
    flow: { t: flow.t, windows: flow.windows, b: flow.b, a: flow.a },
  };
}

/**
 * Deterministic live event batch for an active MBO WS subscription.
 * Step 0 creates an iceberg; step 1 updates that same `id` in place; step 2 emits a sweep
 * (plus an order event for exact symbols); step 3 closes the iceberg.
 */
export function mboLiveEvents(info, seq, now) {
  const est = info.mode === 'estimate';
  const stamp = ev => (est ? { ...ev, estimate: true } : ev);
  const mid = mboMidAt(info, now);
  const cycle = Math.floor(seq / 4);
  const phase = seq % 4;
  const iceId = `live-ice-${info.symbol}-${cycle}`;
  const iceT = now - phase * 200;
  const side = hash3(info.seed, cycle, 101) < 0.5 ? 1 : -1;
  const pt = mid + side * -2;
  const shown = info.root === 'GC' ? 10 : 20;

  if (phase === 0 || phase === 1 || phase === 3) {
    const refills = phase === 0 ? 2 : phase === 1 ? 4 : 5;
    const hidden = shown * refills;
    const status = est ? 'possible' : 'confirmed';
    return [stamp({
      k: 'iceberg',
      id: iceId,
      t: iceT,
      t2: now,
      side,
      pt,
      status,
      refills,
      shown,
      size: shown + hidden,
      hidden,
      conf: est ? 0.62 : 0.91,
      active: !est && phase !== 3,
      oid: status === 'confirmed' ? `live-oid-${info.seed % 100000}-${cycle}` : null,
    })];
  }

  const swpSide = hash3(info.seed, cycle, 102) < 0.5 ? 1 : -1;
  const span = 3;
  const agg = est ? null : `live-agg-${info.seed % 100000}-${cycle}`;
  const events = [stamp({
    k: 'sweep',
    id: `live-swp-${info.symbol}-${cycle}`,
    t: now - 50,
    t2: now,
    side: swpSide,
    pt: mid,
    pt2: mid + swpSide * span,
    prices: span + 1,
    size: info.root === 'GC' ? 40 : 75,
    fills: 5,
    agg,
  })];
  if (!est) {
    const iceberg = 25;
    const ordinary = 50;
    events.push({
      k: 'order',
      id: `live-ord-${info.symbol}-${cycle}`,
      t: now - 50,
      t2: now,
      side: swpSide,
      pt: mid,
      pt2: mid + swpSide * span,
      vwapPt: mid + swpSide,
      size: iceberg + ordinary,
      fills: 5,
      iceberg,
      ordinary,
      hidden: 20,
      agg,
    });
  }
  return events;
}
