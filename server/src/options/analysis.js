// Turns one chain into what the panel and the indicators show. Pure.
import { between, exposure, greeks, impliedVol, isNum, plus, YEAR_MS, years } from './maths.js';

export const METHODS = {
  oi: 'Open interest: every call counts as held by dealers and every put as sold by them. This is an assumption, not what dealers hold.',
  flow: 'Dealer flow, estimated: customer buys and sells are added up from option trades with a side. Open interest fills in the rest.',
};
const DAY = 86400e3, UNUSUAL = 50000;
const round = (v, tick) => +(Math.round(v / tick) * tick).toFixed(8);
const ratioOf = (a, b) => (a == null || !(b > 0) ? null : a / b);
export const expiryId = c => (c.am ? `${c.expiry}A` : c.expiry);

/** Volatility and Greeks for each contract. A contract without them is kept: its open interest still counts. */
export function prepare(chain, now) {
  const out = [];
  for (const c of chain.contracts) {
    if (!(c.expiryMs > now)) continue;
    const T = years(c.expiryMs, now);
    let sigma = c.iv, from = 'source';
    if (!sigma && c.bid > 0 && c.ask >= c.bid) { sigma = impliedVol({ price: (c.bid + c.ask) / 2, S: chain.spot, K: c.strike, T, right: c.right }); from = 'mid price'; }
    const model = sigma ? greeks({ S: chain.spot, K: c.strike, sigma, T, right: c.right }) : null;
    const g = model || (c.gamma != null || c.delta != null ? { gamma: c.gamma, delta: c.delta, vega: null, vanna: null, charm: null } : null);
    out.push({ ...c, id: expiryId(c), T, sigma: sigma || null, ivFrom: sigma ? from : null, g });
  }
  return out;
}

/** Dealer position in contracts. `flow` is what dealers hold after taking the other side of customer trades. */
export function position(c, method, flow) {
  if (c.oi == null) return { size: null, flowPart: null, rest: null };
  const sign = c.right === 'C' ? 1 : -1;
  if (method !== 'flow') return { size: sign * c.oi, flowPart: 0, rest: sign * c.oi };
  const f = Math.max(-c.oi, Math.min(c.oi, flow?.get(c.key) ?? 0)), rest = sign * (c.oi - Math.abs(f));
  return { size: f + rest, flowPart: f, rest };
}
/** Adds new trades to the dealer positions: customers buying leaves dealers short. */
export function applyPrints(flow, prints) { for (const p of prints) if (p.side) flow.set(p.key, (flow.get(p.key) ?? 0) - p.side * p.qty); return flow; }

export function pickExpiries(list, want, now) {
  if (want === 'nearest') return list.slice(0, 1);
  const days = { week: 7, month: 31 }[want];
  if (days) return list.filter(e => e.expiryMs <= now + days * DAY);
  return list.some(e => e.id === want) ? list.filter(e => e.id === want) : list;
}

/** Strike where all options of one expiry would pay out least. */
export function maxPain(contracts) {
  const at = new Map(); let any = false;
  for (const c of contracts) { const r = at.get(c.strike) || [0, 0]; if (c.oi > 0) { r[c.right === 'C' ? 0 : 1] += c.oi; any = true; } at.set(c.strike, r); }
  if (!any) return null;
  const rows = [...at].sort((a, b) => a[0] - b[0]);
  let best = null, low = Infinity;
  for (const [k] of rows) { let pay = 0; for (const [s, [call, put]] of rows) pay += call * Math.max(0, k - s) + put * Math.max(0, s - k); if (pay < low) { low = pay; best = k; } }
  return best;
}

function smile(contracts, spot) {
  const by = new Map();                                            // out-of-the-money side only: its prices are the reliable ones
  for (const c of contracts) if (c.sigma && (c.strike >= spot) === (c.right === 'C')) by.set(c.strike, c.sigma);
  return [...by].sort((a, b) => a[0] - b[0]);
}
/** At-the-money volatility: straight line between the strikes on either side of spot. */
export function atmIv(contracts, spot) { return between(smile(contracts, spot), spot); }
/** Call volatility minus put volatility at 25 delta, in volatility points. Null when 25 delta is not covered. */
export function skew25(contracts) {
  const at = right => between(contracts.filter(c => c.right === right && c.sigma && isNum(c.g?.delta)).map(c => [Math.abs(c.g.delta), c.sigma]), 0.25);
  const call = at('C'), put = at('P');
  return call == null || put == null ? null : (call - put) * 100;
}
/** 85% of the at-the-money straddle: from quotes when both sides have them, else from volatility. */
export function expectedMove(contracts, spot, now) {
  if (!contracts.length) return null;
  const strikes = [...new Set(contracts.map(c => c.strike))], K = strikes.reduce((a, b) => (Math.abs(b - spot) < Math.abs(a - spot) ? b : a));
  const mid = right => { const c = contracts.find(x => x.strike === K && x.right === right); return c?.bid > 0 && c.ask >= c.bid ? (c.bid + c.ask) / 2 : null; };
  const call = mid('C'), put = mid('P'), iv = atmIv(contracts, spot), T = years(contracts[0].expiryMs, now), sd = iv ? spot * iv * Math.sqrt(T) : null;
  const straddle = call != null && put != null ? call + put : sd ? sd * Math.sqrt(2 / Math.PI) : null;
  if (straddle == null) return null;
  return { move: 0.85 * straddle, oneSigma: sd, method: call != null && put != null ? '85% of the at-the-money straddle' : '85% of a straddle priced from volatility' };
}
/** Volatility for exactly 30 days, from the total variance of the expiries around it. */
export function iv30(expiries, now) {
  const v = between(expiries.filter(e => e.atmIv && e.expiryMs - now > DAY).map(e => [(e.expiryMs - now) / DAY, e.atmIv ** 2 * (e.expiryMs - now) / YEAR_MS]), 30);
  return v == null ? null : Math.sqrt(v / (30 * DAY / YEAR_MS));
}

/**
 * chain: see sources.js. flow: Map key -> dealer contracts, only when the source gives trades with a side.
 * ratio: chart price / underlying price, or null when it is not known.
 */
export function analyse({ chain, source, now, ratio = null, tick = 0.01, expiry = 'all', method = 'oi', flow = null, flowSince = null, activity = [] }) {
  const all = prepare(chain, now), S = chain.spot, M = chain.multiplier, move = v => (v == null || !ratio ? null : v * ratio), toChart = k => (ratio ? round(k * ratio, tick) : k);
  const flowOk = !!source.tradeSide && !!flow?.size, used = method === 'flow' && flowOk ? 'flow' : 'oi';
  const groups = Map.groupBy(all, c => c.id);
  const expiries = [...groups].map(([id, list]) => {
    const e = { id, date: list[0].expiry, am: list[0].am, expiryMs: list[0].expiryMs, days: Math.floor((list[0].expiryMs - now) / DAY), atmIv: atmIv(list, S), skew: skew25(list), callOi: null, putOi: null, callVol: null, putVol: null, gex: null, dex: null, vex: null, charm: null };
    for (const c of list) {
      const side = c.right === 'C' ? 'call' : 'put', x = exposure(position(c, used, flow).size, c.g, S, M);
      e[side + 'Oi'] = plus(e[side + 'Oi'], c.oi); e[side + 'Vol'] = plus(e[side + 'Vol'], c.vol);
      for (const k of ['gex', 'dex', 'vex', 'charm']) e[k] = plus(e[k], x[k]);
    }
    const em = expectedMove(list, S, now);
    e.move = em && { value: em.move * (ratio || 1), oneSigma: em.oneSigma && em.oneSigma * (ratio || 1), percent: em.move / S * 100, method: em.method };
    return e;
  }).sort((a, b) => a.expiryMs - b.expiryMs);
  const chosen = pickExpiries(expiries, expiry, now), ids = new Set(chosen.map(e => e.id)), picked = all.filter(c => ids.has(c.id));

  // ---- by strike
  const rows = new Map(), missing = { contracts: picked.length, openInterest: 0, volume: 0, greeks: 0, volatility: 0 };
  let fromFlow = 0, fromRest = 0;
  for (const c of picked) {
    const k = toChart(c.strike), p = position(c, used, flow), x = exposure(p.size, c.g, S, M), side = c.right === 'C' ? 'call' : 'put';
    if (c.oi == null) missing.openInterest++; if (c.vol == null) missing.volume++; if (!c.sigma) missing.volatility++;
    if (c.g?.gamma == null && c.oi !== 0) missing.greeks++;
    const r = rows.get(k) || { strike: k, raw: c.strike, callOi: null, putOi: null, callVol: null, putVol: null, callGex: null, putGex: null, gex: null, absGex: null, dex: null, vex: null, charm: null };
    r[side + 'Oi'] = plus(r[side + 'Oi'], c.oi); r[side + 'Vol'] = plus(r[side + 'Vol'], c.vol); r[side + 'Gex'] = plus(r[side + 'Gex'], x.gex);
    for (const m of ['gex', 'dex', 'vex', 'charm']) r[m] = plus(r[m], x[m]);
    r.absGex = plus(r.absGex, x.gex == null ? null : Math.abs(x.gex));
    rows.set(k, r);
    if (c.g?.gamma != null && p.size != null) { fromFlow += Math.abs(p.flowPart) * c.g.gamma; fromRest += Math.abs(p.rest) * c.g.gamma; }
  }
  const list = [...rows.values()].sort((a, b) => a.strike - b.strike);
  const top = (key, sign = 1) => { let best = null; for (const r of list) if (r[key] != null && sign * r[key] > 0 && (!best || sign * r[key] > sign * best[key])) best = r; return best?.strike ?? null; };
  const total = key => list.reduce((a, r) => plus(a, r[key]), null);
  const near = chosen[0], pain = near ? maxPain(groups.get(near.id)) : null, weight = list.reduce((a, r) => a + Math.abs(r.gex ?? 0), 0);

  // ---- gamma exposure at other prices: only contracts with a volatility can be moved
  const curve = [], live = picked.filter(c => c.sigma && c.oi), base = picked.filter(c => c.oi && c.g?.gamma != null), full = base.length > 0 && live.length === base.length;
  let flip = null;
  if (live.length && live.length >= base.length * 0.9) {
    const prepared = live.map(c => [position(c, used, flow).size, Math.log(c.strike), c.sigma * Math.sqrt(c.T)]);
    for (let i = -60; i <= 60; i++) {
      const s = S * (1 + i * 0.0025), ln = Math.log(s); let sum = 0;
      for (const [size, lk, sd] of prepared) { const d = (ln - lk) / sd + sd / 2; sum += size * Math.exp(-d * d / 2) / sd; }
      curve.push([s * (ratio || 1), sum * M * s * 0.01 / Math.sqrt(2 * Math.PI)]);
    }
    const here = S * (ratio || 1);
    for (let i = 1; i < curve.length; i++) { const [a, b] = [curve[i - 1], curve[i]]; if (a[1] * b[1] < 0 || (b[1] === 0 && a[1] !== 0)) { const x = a[0] + (b[0] - a[0]) * -a[1] / (b[1] - a[1]); if (flip == null || Math.abs(x - here) < Math.abs(flip - here)) flip = x; } }
  }

  // ---- volatility
  const cells = new Map(), shown = expiries.slice(0, 8);
  for (const e of shown) for (const [k, v] of smile(groups.get(e.id), S)) if (Math.abs(k / S - 1) <= 0.2) cells.set(`${e.id}|${k}`, v);
  const strikes = [...new Set([...cells.keys()].map(k => +k.split('|')[1]))].sort((a, b) => a - b), step = Math.max(1, Math.ceil(strikes.length / 40)), kept = strikes.filter((_, i) => i % step === 0);
  const curveOf = near && smile(groups.get(near.id), S).map(([k, v]) => [toChart(k), v]);

  // ---- grid: strike by expiry, around the price
  const gridStrikes = list.filter(r => Math.abs(r.raw / S - 1) <= 0.1).sort((a, b) => (b.absGex ?? 0) - (a.absGex ?? 0) || Math.abs(a.raw - S) - Math.abs(b.raw - S)).slice(0, 25).map(r => r.strike).sort((a, b) => b - a);
  const gridIndex = new Map(gridStrikes.map((k, i) => [k, i])), blank = () => shown.map(() => gridStrikes.map(() => null)), grid = { gex: blank(), oi: blank(), vol: blank() };
  shown.forEach((e, x) => { for (const c of groups.get(e.id)) { const y = gridIndex.get(toChart(c.strike)); if (y === undefined) continue; const g = exposure(position(c, used, flow).size, c.g, S, M).gex; grid.gex[x][y] = plus(grid.gex[x][y], g); grid.oi[x][y] = plus(grid.oi[x][y], c.oi); grid.vol[x][y] = plus(grid.vol[x][y], c.vol); } });

  const oi = [total('callOi'), total('putOi')], vol = [total('callVol'), total('putVol')], byId = new Map(all.map(c => [c.key, c]));
  return {
    asOf: chain.asOf, spot: S, ratio, chartSpot: move(S), multiplier: M,
    method: { used, asked: method, text: METHODS[used], flowAvailable: flowOk, fallbackShare: used === 'oi' ? 1 : fromFlow + fromRest > 0 ? fromRest / (fromFlow + fromRest) : null, since: used === 'flow' ? flowSince : null,
      reason: flowOk ? null : source.tradeSide ? 'No option trades with a side have arrived yet.' : 'This source has no option trades with a buy or sell side, so dealer flow cannot be estimated.' },
    expiries, chosen: [...ids], rows: list, missing,
    levels: { callWall: used === 'flow' ? top('gex') : top('callOi'), putWall: used === 'flow' ? top('gex', -1) : top('putOi'), maxPain: pain == null ? null : toChart(pain), painExpiry: near?.id ?? null, flip,
      strongest: list.filter(r => r.gex).sort((a, b) => Math.abs(b.gex) - Math.abs(a.gex)).slice(0, 3).map(r => ({ strike: r.strike, gex: r.gex, share: Math.abs(r.gex) / weight })) },
    totals: { gex: total('gex'), absGex: total('absGex'), dex: total('dex'), vex: total('vex'), charm: total('charm'), callOi: oi[0], putOi: oi[1], callVol: vol[0], putVol: vol[1], putCallOi: ratioOf(oi[1], oi[0]), putCallVol: ratioOf(vol[1], vol[0]) },
    curve: { points: curve, reason: curve.length ? (full ? null : 'A few contracts without volatility are left out.') : 'The source gives no volatility, so exposure at other prices cannot be worked out.' },
    move: near?.move ?? null,
    volatility: { iv30: iv30(expiries, now), smile: curveOf || [], smileExpiry: near?.id ?? null, surface: { expiries: shown.map(e => e.id), strikes: kept.map(toChart), iv: shown.map(e => kept.map(k => cells.get(`${e.id}|${k}`) ?? null)) } },
    grid: { expiries: shown.map(e => e.id), strikes: gridStrikes, ...grid },
    flow: summariseFlow(activity.filter(a => ids.has(a.expiry)), byId, !!source.tradeSide, toChart),
  };
}

/** What traded. Without a side there is only call and put premium, never "bought" or "sold". */
export function summariseFlow(activity, contracts, hasSide, toChart = k => k) {
  const byStrike = new Map(), byContract = new Map(), byExpiry = new Map(), buckets = new Map(), blank = () => ({ call: 0, put: 0, net: hasSide ? 0 : null });
  const put = (map, key, a, extra) => { const r = map.get(key) || map.set(key, { ...extra, ...blank() }).get(key); r[a.right === 'C' ? 'call' : 'put'] += a.premium; if (hasSide) r.net += a.side * (a.right === 'C' ? 1 : -1) * a.premium; return r; };
  for (const a of activity) {
    put(byStrike, toChart(a.strike), a, { strike: toChart(a.strike) }); put(byExpiry, a.expiry, a, { expiry: a.expiry }); put(buckets, Math.floor(a.t / 300000) * 300000, a, { t: Math.floor(a.t / 300000) * 300000 });
    const r = byContract.get(a.key) || byContract.set(a.key, { key: a.key, expiry: a.expiry, right: a.right, strike: a.strike, qty: 0, premium: 0, oi: contracts.get(a.key)?.oi ?? null }).get(a.key); r.qty += a.qty; r.premium += a.premium;
  }
  const top = [...byContract.values()].sort((a, b) => b.premium - a.premium);
  return { hasSide, hasSweeps: false, kind: hasSide ? 'Option trades with a side.' : 'Change in volume between two snapshots, priced at the last trade. The side is not known.', since: activity[0]?.t ?? null,
    byStrike: [...byStrike.values()].sort((a, b) => a.strike - b.strike), byExpiry: [...byExpiry.values()].sort((a, b) => (a.expiry < b.expiry ? -1 : 1)), buckets: [...buckets.values()].sort((a, b) => a.t - b.t),
    top: top.slice(0, 20), unusual: top.filter(r => r.oi != null && r.qty > r.oi && r.premium >= UNUSUAL).slice(0, 20), latest: activity.slice(-60).reverse().map(a => ({ ...a, chartStrike: toChart(a.strike) })) };
}

/** Volume that appeared since the last snapshot of the same trading day. */
export function volumeChanges(before, chain) {
  const out = [];
  if (before) for (const c of chain.contracts) {
    const was = before.get(c.key), qty = was == null || c.vol == null ? 0 : c.vol - was;
    if (qty > 0 && c.last > 0) out.push({ t: chain.asOf, key: c.key, expiry: expiryId(c), right: c.right, strike: c.strike, qty, px: c.last, premium: qty * c.last * chain.multiplier, side: null });
  }
  return out;
}
