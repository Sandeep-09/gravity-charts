// Small fetch + disk-cache helpers for the external reference data proxies (Cboe, CFTC, FRED).
// Responses are cached under CONFIG.extDir so a restart does not re-request public endpoints.
import fs from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_TIMEOUT = 15000;

export async function fetchText(url, { fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT, headers = {} } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: { 'user-agent': 'GravityChart/1.0 (reference series; contact: local operator)', accept: 'text/csv,application/json;q=0.9,*/*;q=0.5', ...headers },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchJson(url, opts = {}) {
  return JSON.parse(await fetchText(url, opts));
}

/** Read a cache file. Malformed or unreadable files are treated as a miss. */
export async function readCache(file) {
  try {
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    return raw && typeof raw.at === 'number' ? raw : null;
  } catch {
    return null;
  }
}

/** Atomic write: temp file in the same directory, then rename. */
export async function writeCache(file, value, at = Date.now()) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  await fs.writeFile(tmp, JSON.stringify({ at, value }) + '\n', { mode: 0o600 });
  await fs.rename(tmp, file);
}

/**
 * Return the cached value when it is younger than ttlMs; otherwise run `load()` and store it.
 * A failed load leaves any previous cache file untouched.
 */
export async function cachedValue(file, ttlMs, load, { now = Date.now } = {}) {
  const at = typeof now === 'function' ? now() : now;
  if (!Number.isFinite(at)) throw new Error('Invalid cache clock');
  const hit = await readCache(file);
  if (hit && at >= hit.at && at - hit.at < ttlMs) return { value: hit.value, at: hit.at, cached: true };
  const value = await load();
  await writeCache(file, value, at);
  return { value, at, cached: false };
}

/** Short, non-sensitive error text for API responses. */
export const errorText = (e) => String(e?.message || e || 'unknown error').slice(0, 200);
