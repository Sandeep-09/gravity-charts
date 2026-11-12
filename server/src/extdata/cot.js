// CFTC Commitments of Traders, legacy futures-only, weekly. Public Socrata API, no key.
// Market codes verified against the dataset: NQ 209742, GC 088691. Cached for 24 hours.
import path from 'node:path';
import { CONFIG, rootOf } from '../config.js';
import { cachedValue, errorText, fetchJson } from './http.js';

export const COT_CODES = { NQ: '209742', GC: '088691' };
const TTL_MS = 24 * 3600e3;
const BASE = 'https://publicreporting.cftc.gov/resource/6dca-aqww.json';

const num = v => (v === '' || v == null ? NaN : Number(v));

function reportDateMs(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : NaN;
}

/**
 * Rows from the Socrata dataset -> ascending [reportDateMs, nonCommNet, commNet, openInterest].
 * Net = long - short for each trader category.
 */
export function parseCotRows(rows) {
  const points = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const t = reportDateMs(r.report_date_as_yyyy_mm_dd);
    const ncLong = num(r.noncomm_positions_long_all);
    const ncShort = num(r.noncomm_positions_short_all);
    const cLong = num(r.comm_positions_long_all);
    const cShort = num(r.comm_positions_short_all);
    const oi = num(r.open_interest_all);
    if (!Number.isFinite(t) || !Number.isFinite(ncLong) || !Number.isFinite(ncShort) || !Number.isFinite(cLong) || !Number.isFinite(cShort)) continue;
    points.push([t, ncLong - ncShort, cLong - cShort, Number.isFinite(oi) ? oi : NaN]);
  }
  points.sort((a, b) => a[0] - b[0]);
  return points;
}

export function cotUrl(code, limit = 260) {
  const q = new URLSearchParams({
    $limit: String(limit),
    $where: `cftc_contract_market_code='${code}'`,
    $order: 'report_date_as_yyyy_mm_dd DESC',
  });
  return `${BASE}?${q}`;
}

/** {status, symbol, provider, market, points, fetchedAt, cached}; never throws. */
export async function cot(symbol, { fetchImpl = fetch, dir = CONFIG.extDir || path.join(CONFIG.dataDir, 'ext'), now = Date.now, timeoutMs = 20000, limit = 260 } = {}) {
  const root = rootOf(symbol);
  const code = COT_CODES[root];
  if (!code) return { status: 'unsupported', symbol: root, provider: 'CFTC', reason: `No COT market code is mapped for ${root}` };
  const file = path.join(dir, `cot-${code}.json`);
  try {
    const { value, at, cached } = await cachedValue(file, TTL_MS, async () => {
      const rows = await fetchJson(cotUrl(code, limit), { fetchImpl, timeoutMs });
      const points = parseCotRows(rows);
      if (!points.length) throw new Error('empty CFTC report');
      return { provider: 'CFTC', market: { code, root }, points };
    }, { now });
    return { status: 'ready', symbol: root, provider: value.provider, market: value.market, points: value.points, fetchedAt: at, cached };
  } catch (e) {
    return { status: 'unavailable', symbol: root, provider: 'CFTC', market: { code, root }, error: errorText(e) };
  }
}

export const COT_TTL_MS = TTL_MS;
