// Cboe daily volatility index history for the CME underlyings: VXN for NQ, GVZ for GC.
// Public, no login. The daily CSV is cached for six hours under CONFIG.extDir.
import path from 'node:path';
import { CONFIG, rootOf } from '../config.js';
import { cachedValue, errorText, fetchText } from './http.js';

const SERIES = { NQ: 'VXN', GC: 'GVZ' };
const TTL_MS = 6 * 3600e3;
const BASE = 'https://cdn.cboe.com/api/global/us_indices/daily_prices';

/** "09/14/2009" -> UTC midnight ms. Returns NaN for anything else. */
function cboeDate(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(s).trim());
  return m ? Date.UTC(+m[3], +m[1] - 1, +m[2]) : NaN;
}

/** Parse the Cboe CSV (DATE,OPEN,HIGH,LOW,CLOSE) into ascending [dateMs, close] points. */
export function parseCboeCsv(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const points = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const cols = line.split(',');
    if (i === 0 || /^date$/i.test(cols[0].trim())) continue;
    const t = cboeDate(cols[0]);
    const raw = cols[4] ?? cols[1];
    if (raw == null || String(raw).trim() === '') continue;
    const close = Number(raw);
    if (!Number.isFinite(t) || !Number.isFinite(close)) continue;
    points.push([t, close]);
  }
  points.sort((a, b) => a[0] - b[0]);
  return points;
}

export function volIndexSeries(symbol) {
  return SERIES[rootOf(symbol)] || null;
}

/**
 * {symbol, series, provider, status, points:[[dateMs, close],...], fetchedAt, cached}
 * Never throws: unsupported symbols and network failures are reported in `status`.
 */
export async function volIndex(symbol, { fetchImpl = fetch, dir = CONFIG.extDir || path.join(CONFIG.dataDir, 'ext'), now = Date.now, timeoutMs = 15000 } = {}) {
  const root = rootOf(symbol);
  const series = SERIES[root];
  if (!series) return { status: 'unsupported', symbol: root, provider: 'Cboe', reason: `No volatility index is mapped for ${root}` };
  const file = path.join(dir, `${series.toLowerCase()}-history.json`);
  try {
    const { value, at, cached } = await cachedValue(file, TTL_MS, async () => {
      const text = await fetchText(`${BASE}/${series}_History.csv`, { fetchImpl, timeoutMs });
      const points = parseCboeCsv(text);
      if (!points.length) throw new Error('empty Cboe history');
      return { provider: 'Cboe', series, points: points.slice(-2000) };
    }, { now });
    return { status: 'ready', symbol: root, provider: value.provider, series: value.series, points: value.points, fetchedAt: at, cached };
  } catch (e) {
    return { status: 'unavailable', symbol: root, provider: 'Cboe', series, error: errorText(e) };
  }
}

export const VOL_INDEX_TTL_MS = TTL_MS;
