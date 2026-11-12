// DataProbe folder layout helpers (read-only).
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG, META, rootOf, niftyInstrument } from './config.js';

export const SEG_RE = /^(\d{4}-\d{2}-\d{2})-([0-9a-f-]{36})-(\d+)\.jsonl(\.gz)?$/;
export const FOLDER_RE = /^([A-Z]+[FGHJKMNQUVXZ]\d{1,2})-([0-9a-f]+)$/;

export const eventsDir = () => path.join(CONFIG.probeDir, 'events');
export const snapshotPath = (folder) => path.join(CONFIG.probeDir, `${folder}.json`);

/**
 * Segments in an instance folder, ascending by segment number. `.gz.tmp` files (compression in
 * progress) are never listed; a `.jsonl.gz` exists only once it is complete and verified.
 */
export function listSegments(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  const bySeg = new Map();
  for (const name of names) {
    const m = SEG_RE.exec(name);
    if (!m) continue;
    const key = `${m[2]}:${+m[3]}`;
    let s = bySeg.get(key);
    if (!s) bySeg.set(key, (s = { session: m[2], seg: +m[3], date: m[1], jsonl: null, gz: null }));
    if (m[4]) s.gz = path.join(dir, name); else s.jsonl = path.join(dir, name);
  }
  return [...bySeg.values()].sort((a, b) => (a.session === b.session ? a.seg - b.seg : a.date.localeCompare(b.date) || a.seg - b.seg));
}

/** Instance folders: [{folder, contract, inst, dir}]. */
export function listFolders() {
  let names;
  try { names = fs.readdirSync(eventsDir()); } catch { return []; }
  const out = [];
  for (const name of names) {
    const m = FOLDER_RE.exec(name);
    if (m && META[rootOf(m[1])]) out.push({ folder: name, contract: m[1], inst: m[2], dir: path.join(eventsDir(), name) });
  }
  return out;
}

/** Active contract per root, e.g. {NQ:'NQZ6', GC:'GCZ6'} from /etc/probe-contracts.json, else inferred from folders. */
export function activeContracts() {
  const out = {};
  try {
    const j = JSON.parse(fs.readFileSync(CONFIG.contractsFile, 'utf8'));
    for (const [root, c] of Object.entries(j.active || {})) if (META[root]) out[root] = c;
  } catch { /* fall back below */ }
  for (const root of Object.keys(META)) {
    if (out[root]) continue;
    let best = null, bestM = 0;
    for (const f of listFolders()) {
      if (rootOf(f.contract) !== root) continue;
      try { const m = fs.statSync(f.dir).mtimeMs; if (m > bestM) { bestM = m; best = f.contract; } } catch { /* gone */ }
    }
    if (best) out[root] = best;
  }
  if (CONFIG.dhanEnabled && niftyInstrument()?.symbol) out.NIFTY = niftyInstrument().symbol;
  if (CONFIG.dhanEnabled && CONFIG.dhanSpotEnabled) out.NIFTY_SPOT = 'NIFTY_SPOT';
  return out;
}

export function exchangeOf(root) {
  try {
    const j = JSON.parse(fs.readFileSync(CONFIG.contractsFile, 'utf8'));
    if (j.exchange && j.exchange[root]) return j.exchange[root];
  } catch { /* default */ }
  return META[root] ? META[root].exchange : 'CME';
}

export function mtimeMs(p) {
  try { return fs.statSync(p).mtimeMs; } catch { return 0; }
}
