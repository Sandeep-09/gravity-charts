// Option chain sources. Each one turns its own answer into the same chain:
//   {underlying, asOf, spot, multiplier, contracts:[{key, expiry:'YYYY-MM-DD', am, expiryMs, right:'C'|'P', strike,
//     bid, ask, last, lastMs, iv, oi, vol, delta, gamma}], prints:[{t, key, qty, px, side:1|-1|0}]}
// Anything the source does not give stays null. `side` is 1 when a customer bought and -1 when a customer sold.
import { isNum } from './maths.js';

const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const above = v => { const n = num(v); return n !== null && n > 0 ? n : null; };
const count = v => { const n = num(v); return n !== null && n >= 0 ? n : null; };

/** Time of a wall clock in `tz`, daylight saving included. */
export function zoneTime(tz, y, mo, d, h, mi, s = 0) {
  const local = Date.UTC(y, mo - 1, d, h, mi, s);
  const offset = ts => { const p = {}; for (const x of zone(tz).formatToParts(ts)) p[x.type] = +x.value; return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ts / 1000) * 1000; };
  return local - offset(local - offset(local));
}
const zones = new Map();
const zone = tz => zones.get(tz) || zones.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })).get(tz);
const NY = 'America/New_York';
const memo = new Map();
function cached(key, make) { if (!memo.has(key)) { if (memo.size > 8000) memo.clear(); memo.set(key, make()); } return memo.get(key); }
const wall = (text, tz) => cached(tz + text, () => { const m = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)(?::(\d\d))?/.exec(text || ''); return m ? (tz === 'UTC' ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) : zoneTime(tz, +m[1], +m[2], +m[3], +m[4], +m[5], +(m[6] || 0))) : null; });

// ---------------------------------------------------------------- delayed US chains (exchange web site)
export const CBOE_URL = 'https://cdn-api.cboe.com/api/global/delayed_quotes/options/';
/** Reads one delayed chain. The body's own time is UTC; trade times are New York time. */
export function parseCboe(body) {
  const d = body?.data, spot = above(d?.current_price), asOf = wall(body?.timestamp ?? d?.timestamp, 'UTC');
  if (!Array.isArray(d?.options) || spot === null || asOf === null) return null;
  const contracts = [];
  for (const o of d.options) {
    const m = /^([A-Z]+?)(\d\d)(\d\d)(\d\d)([CP])(\d{8})$/.exec(o?.option || '');
    if (!m || +m[3] < 1 || +m[3] > 12 || +m[4] < 1 || +m[4] > 31 || !+m[6]) continue;
    const am = m[1] === 'NDX';                                    // settles on the opening prints; NDXP and the ETFs at the close
    contracts.push({ key: o.option, expiry: `20${m[2]}-${m[3]}-${m[4]}`, am, right: m[5], strike: +m[6] / 1000,
      expiryMs: cached(`${am}${m[2]}${m[3]}${m[4]}`, () => zoneTime(NY, 2000 + +m[2], +m[3], +m[4], am ? 9 : 16, am ? 30 : 0)),
      bid: above(o.bid), ask: above(o.ask), last: above(o.last_trade_price), lastMs: wall(o.last_trade_time, NY),
      iv: above(o.iv), oi: count(o.open_interest), vol: count(o.volume), delta: num(o.delta), gamma: num(o.gamma) });
  }
  return { asOf, spot, multiplier: 100, contracts, prints: [] };
}
const cboe = (symbol, info) => ({
  ...info, currency: '$', name: 'Cboe delayed quotes', delay: 'At least 15 minutes delayed', tradeSide: false, ttl: 60000,
  async load({ fetchImpl = fetch } = {}) {
    const r = await fetchImpl(`${CBOE_URL}${symbol}.json`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`chain request failed with ${r.status}`);
    return parseCboe(await r.json());
  },
});

/** Stand-ins: neither chain is an option on the future itself. */
export const STAND_INS = {
  NQ: { NDX: cboe('_NDX', { underlying: 'Nasdaq-100 index (NDX)', standIn: 'Nasdaq-100 index options stand in for options on the NQ future. Strikes are moved to the future’s price.' }),
    QQQ: cboe('QQQ', { underlying: 'QQQ fund', standIn: 'Options on the QQQ fund stand in for options on the NQ future. Strikes are moved to the future’s price.' }) },
  GC: { GLD: cboe('GLD', { underlying: 'GLD fund', standIn: 'Options on the GLD gold fund stand in for options on the GC future. Strikes are moved to the future’s price.' }) },
};

// ---------------------------------------------------------------- Indian chains, through the module the server already has
/** Open interest arrives in units of the underlying, so the multiplier is 1. There are no quotes, volume or volatility. */
export function parseDhan(v) {
  if (v?.status !== 'ready') return null;
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(v.expiry || ''); if (!m || !isNum(v.fetchedAt)) return null;
  const expiryMs = Date.UTC(+m[1], m[2] - 1, +m[3], 10, 0), contracts = [];                    // 15:30 in India
  for (const row of v.rows || []) for (const [right, q] of [['C', row.ce], ['P', row.pe]]) {
    if (!q || !(row.strike > 0)) continue;
    const delta = num(q.delta), gamma = num(q.gamma), none = !delta && !gamma;                    // both zero means "not supplied"
    contracts.push({ key: `${v.expiry}${right}${row.strike}`, expiry: v.expiry, am: false, expiryMs, right, strike: row.strike, bid: null, ask: null, last: null, lastMs: null, iv: null,
      oi: count(q.oi), vol: null, delta: none ? null : delta, gamma: none || gamma < 0 ? null : gamma });
  }
  return { asOf: v.fetchedAt, spot: v.spot, multiplier: 1, contracts, prints: [] };
}
export const dhanSource = (root, getChain) => ({
  underlying: root.replace(/^EQ:/, ''), standIn: null, currency: '₹', name: 'Dhan option chain', delay: 'Snapshot, nearest expiry only', tz: 'Asia/Kolkata', tradeSide: false, ttl: 60000,
  async load() { const v = await getChain(root); if (v?.status !== 'ready') throw Object.assign(new Error(v?.message || 'Option chain unavailable'), { shown: true }); return parseDhan(v); },
});
