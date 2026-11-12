// FRED economic series through the public fredgraph.csv endpoint (no API key).
// The series id is validated against a strict allow-list pattern; results are cached for 24 hours.
import path from 'node:path';
import { CONFIG } from '../config.js';
import { cachedValue, errorText, fetchText } from './http.js';

const TTL_MS = 24 * 3600e3;
const BASE = 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=';
const ID_RE = /^[A-Z0-9][A-Z0-9_.-]{1,31}$/;

/** Parse "observation_date,SERIES\n1962-01-02,4.03" into ascending [dateMs, value]. */
export function parseFredCsv(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const points = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const comma = line.indexOf(',');
    if (comma < 0) continue;
    const date = line.slice(0, comma).trim();
    const raw = line.slice(comma + 1).trim();
    if (i === 0 && !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const value = raw === '.' || raw === '' ? NaN : Number(raw);
    const t = Date.parse(date);
    if (!Number.isFinite(t) || !Number.isFinite(value)) continue;
    points.push([t, value]);
  }
  points.sort((a, b) => a[0] - b[0]);
  return points;
}

export function validFredId(id) {
  return ID_RE.test(String(id || '').toUpperCase());
}

/** {status, id, provider, points, fetchedAt, cached}; never throws. */
export async function fred(id, { fetchImpl = fetch, dir = CONFIG.extDir || path.join(CONFIG.dataDir, 'ext'), now = Date.now, timeoutMs = 15000 } = {}) {
  const series = String(id || '').toUpperCase();
  if (!validFredId(series)) return { status: 'unsupported', id: series, provider: 'FRED', reason: 'Invalid FRED series id' };
  const file = path.join(dir, `fred-${series}.json`);
  try {
    const { value, at, cached } = await cachedValue(file, TTL_MS, async () => {
      const text = await fetchText(BASE + encodeURIComponent(series), { fetchImpl, timeoutMs });
      const points = parseFredCsv(text);
      if (!points.length) throw new Error('empty FRED series');
      return { provider: 'FRED', id: series, points: points.slice(-4000) };
    }, { now });
    return { status: 'ready', id: series, provider: value.provider, points: value.points, fetchedAt: at, cached };
  } catch (e) {
    return { status: 'unavailable', id: series, provider: 'FRED', error: errorText(e) };
  }
}

export const FRED_TTL_MS = TTL_MS;
