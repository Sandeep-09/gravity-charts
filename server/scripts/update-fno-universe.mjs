#!/usr/bin/env node
// Refresh the NSE F&O stock list from Dhan's public scrip master. Needs no login, token or
// broker connection, and writes list metadata only: it never subscribes to anything.
//   node scripts/update-fno-universe.mjs [--output FILE] [--url URL] [--allow-drop]
// Any failure leaves the last good file untouched and exits 1.
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { CONFIG } from '../src/config.js';
import { MASTER_URL, parseUniverse, checkUniverse, saveUniverse } from '../src/dhan-universe.js';

export async function downloadMaster({ url = MASTER_URL, timeoutMs = 60000, delays = [5000, 20000, 60000], log = console.error } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) { await response.body?.cancel(); throw new Error(`HTTP ${response.status}`); }
      return { csv: await response.text(), modified: response.headers.get('last-modified') };
    } catch (e) {
      const reason = e.cause?.code || e.cause?.message || e.message;
      if (attempt >= delays.length) throw new Error(`download failed after ${attempt + 1} attempts: ${reason}`);
      log(`download attempt ${attempt + 1} failed (${reason}), retrying in ${delays[attempt] / 1000}s`);
      await new Promise(r => setTimeout(r, delays[attempt]));
    }
  }
}

function readPrevious(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(data?.instruments) ? data : null;
  } catch { return null; }
}

export async function updateUniverse({ file, url = MASTER_URL, allowDrop = false, now = Date.now(), minStocks, ...download }) {
  const { csv, modified } = await downloadMaster({ url, ...download });
  const data = parseUniverse(csv, { now });
  const change = checkUniverse(data, readPrevious(file), { now, minStocks, maxDrop: allowDrop ? 1 : undefined });
  const published = Date.parse(modified);
  saveUniverse(file, { ...data, source: url, sourceModifiedAt: Number.isFinite(published) ? new Date(published).toISOString() : null });
  return { ...change, unmatched: data.unmatched };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { output: { type: 'string' }, url: { type: 'string' }, 'allow-drop': { type: 'boolean' } } });
    const file = values.output || CONFIG.dhanUniverseFile;
    const r = await updateUniverse({ file, url: values.url, allowDrop: values['allow-drop'] });
    const names = list => list.length ? ` (${list.join(', ')})` : '';
    console.log(`F&O list updated: ${r.stocks} stocks, ${r.added.length} added${names(r.added)}, ${r.removed.length} removed${names(r.removed)}, ${r.unmatched.length} unmatched${names(r.unmatched)} -> ${file}`);
  } catch (e) {
    console.error(`F&O list not updated, last good copy kept: ${e.message}`);
    process.exitCode = 1;
  }
}
