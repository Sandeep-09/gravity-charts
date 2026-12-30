// Public instrument metadata only. Never read account credentials here.
import fs from 'node:fs';
import path from 'node:path';
import { parseCsv } from './dhan-protocol.js';

export const MASTER_URL = 'https://images.dhan.co/api-data/api-scrip-master.csv';
const isTestSymbol = symbol => /^\d{3}NSETEST$/.test(symbol || '');
const expiryTime = value => Date.parse(value?.slice(0, 10) + 'T15:30:00+05:30');
export function validInstrument(i, now = Date.now()) {
  return i && ['EQ', 'FUT'].includes(i.kind) && i.id === `${i.kind}:${i.underlying}` &&
    typeof i.underlying === 'string' && !!i.underlying && !isTestSymbol(i.underlying) && /^\d+$/.test(i.securityId) &&
    Number.isFinite(i.tick) && i.tick > 0 && Number.isFinite(i.lotSize) && i.lotSize > 0 &&
    i.segment === (i.kind === 'EQ' ? 'NSE_EQ' : 'NSE_FNO') &&
    (i.kind === 'EQ' || expiryTime(i.expiry) >= now);
}
export function parseUniverse(csv, { now = Date.now(), limit = 0 } = {}) {
  const end = csv.indexOf('\n');
  const head = parseCsv(csv.slice(0, end).trim())[0];
  for (const col of ['SEM_EXM_EXCH_ID', 'SEM_SEGMENT', 'SEM_SMST_SECURITY_ID', 'SEM_INSTRUMENT_NAME', 'SEM_TRADING_SYMBOL', 'SEM_EXPIRY_DATE', 'SEM_TICK_SIZE', 'SEM_LOT_UNITS', 'SEM_SERIES']) {
    if (!head.includes(col)) throw new Error(`Dhan master lacks ${col}`);
  }
  const futures = new Map(), cash = new Map(), unmatched = [], excludedTests = new Set();
  // Scan lines without splitting the entire options directory into an array of objects.
  for (let p = end + 1; p < csv.length;) {
    let q = csv.indexOf('\n', p); if (q < 0) q = csv.length;
    const line = csv.slice(p, q).trim(); p = q + 1;
    if (!line.startsWith('NSE,') || !(line.includes(',FUTSTK,') || line.includes(',EQUITY,'))) continue;
    const cells = parseCsv(line)[0], r = Object.fromEntries(head.map((h, n) => [h, cells[n]]));
    const common = { securityId: r.SEM_SMST_SECURITY_ID, tick: +r.SEM_TICK_SIZE / 100, tradingSymbol: r.SEM_TRADING_SYMBOL };
    if (r.SEM_SEGMENT === 'E' && r.SEM_SERIES === 'EQ' && r.SEM_INSTRUMENT_NAME === 'EQUITY') {
      const symbol = r.SEM_TRADING_SYMBOL;
      const i = { ...common, id: `EQ:${symbol}`, kind: 'EQ', underlying: symbol, segment: 'NSE_EQ', name: r.SM_SYMBOL_NAME || r.SEM_CUSTOM_SYMBOL || symbol, lotSize: 1, expiry: null };
      // Ambiguous cash matches must never silently select an arbitrary security id.
      if (cash.has(symbol)) cash.set(symbol, null); else cash.set(symbol, i);
    }
    if (r.SEM_SEGMENT !== 'D' || r.SEM_INSTRUMENT_NAME !== 'FUTSTK') continue;
    const match = /^(.*)-[A-Za-z]{3}\d{4}-FUT$/.exec(r.SEM_TRADING_SYMBOL);
    if (!match || expiryTime(r.SEM_EXPIRY_DATE) < now || !Number.isFinite(expiryTime(r.SEM_EXPIRY_DATE))) continue;
    const underlying = match[1];
    if (isTestSymbol(underlying)) { excludedTests.add(underlying); continue; }
    const expiry = r.SEM_EXPIRY_DATE.slice(0, 10);
    const i = { ...common, id: `FUT:${underlying}`, kind: 'FUT', underlying, segment: 'NSE_FNO', name: underlying + ' Futures', lotSize: +r.SEM_LOT_UNITS, expiry };
    const prior = futures.get(underlying);
    if (!prior || expiry < prior.expiry) futures.set(underlying, i);
  }
  const pairs = [];
  for (const underlying of [...futures.keys()].sort()) {
    const eq = cash.get(underlying), fut = futures.get(underlying);
    if (!validInstrument(eq, now) || !validInstrument(fut, now)) { unmatched.push(underlying); continue; }
    pairs.push([eq, { ...fut, name: eq.name + ' Futures' }]);
  }
  if (!pairs.length) throw new Error('No matched unexpired Dhan stock futures/cash pairs');
  if (limit > 0) {
    const priority = ['RELIANCE', 'HDFCBANK', 'SBIN'];
    const rank = pair => { const n = priority.indexOf(pair[0].underlying); return n < 0 ? priority.length : n; };
    pairs.sort((a,b) => rank(a)-rank(b) || a[1].expiry.localeCompare(b[1].expiry) || a[0].underlying.localeCompare(b[0].underlying));
  }
  return { generatedAt: new Date(now).toISOString(), instruments: (limit > 0 ? pairs.slice(0, limit) : pairs).flat(), unmatched, excludedTests: [...excludedTests].sort() };
}
export function loadUniverse(file, now = Date.now()) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { ...data, excludedTests: [...new Set([...(data.excludedTests || []), ...data.instruments.filter(i => isTestSymbol(i.underlying)).map(i => i.underlying)])].sort(), instruments: data.instruments.filter(i => validInstrument(i, now)), unmatched: data.unmatched || [] };
  } catch { return { generatedAt: null, instruments: [], unmatched: [] }; }
}
export function saveUniverse(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(data) + '\n', { mode: 0o644 });
    fs.renameSync(temp, file);
  } catch (e) { fs.rmSync(temp, { force: true }); throw e; }
}
const underlyings = data => new Set((data?.instruments || []).filter(i => i.kind === 'EQ').map(i => i.underlying));
// Reject a list that parses but is implausible next to the last good copy: a cut-off or
// partly published master must not replace it. Returns the membership change when accepted.
export function checkUniverse(data, previous, { minStocks = 150, maxDrop = .1, now = Date.now() } = {}) {
  const bad = data.instruments.filter(i => !validInstrument(i, now));
  if (bad.length) throw new Error(`${bad.length} instruments lack required fields`);
  const next = underlyings(data), before = underlyings(previous);
  if (next.size < minStocks) throw new Error(`only ${next.size} stocks, expected at least ${minStocks}`);
  if (data.unmatched.length > next.size * .05) throw new Error(`${data.unmatched.length} futures have no cash instrument`);
  const removed = [...before].filter(s => !next.has(s)), added = before.size ? [...next].filter(s => !before.has(s)) : [];
  if (removed.length > before.size * maxDrop) throw new Error(`${removed.length} of ${before.size} stocks disappeared, limit ${Math.round(maxDrop * 100)}%`);
  return { stocks: next.size, added, removed };
}
export function nextUniverseRefresh(now = Date.now()) {
  const local = now + 19800000;
  let next = Math.floor(local / 86400000) * 86400000 + (8 * 60 + 45) * 60000;
  if (next <= local) next += 86400000;
  return next - local;
}
export class DhanUniverse {
  constructor({ file, limit = 0, onUpdate = () => {}, onError = () => {}, fetchMaster = async () => {
    const response = await fetch(MASTER_URL, { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error('Dhan master download failed');
    return response.text();
  } }) { Object.assign(this, { file, limit, onUpdate, onError, fetchMaster }); this.stopped = false; }
  async start() {
    const cached = loadUniverse(this.file);
    if (cached.instruments.length) {
      if (this.limit > 0) {
        const priority = ['RELIANCE', 'HDFCBANK', 'SBIN'];
        const ids = [...new Set(cached.instruments.map(i => i.underlying))];
        const rank = id => priority.includes(id) ? priority.indexOf(id) : priority.length;
        ids.sort((a,b) => rank(a)-rank(b) || a.localeCompare(b));
        const selected = new Set(ids.slice(0,this.limit));
        cached.instruments = cached.instruments.filter(i => selected.has(i.underlying));
      }
      this.onUpdate(cached);
    }
    await this.refresh();
    if (!this.stopped) this.rollTimer = setInterval(() => this.roll(), 30 * 60000);
  }
  async refresh() {
    clearTimeout(this.timer);
    if (this.refreshing) return;
    this.refreshing = true;
    let delay;
    try {
      const csv = await this.fetchMaster();
      this.candidates = csv.split(/\r?\n/).filter((line,n) => !n || line.startsWith('NSE,') && (line.includes(',FUTSTK,') || line.includes(',EQUITY,'))).join('\n');
      const data = parseUniverse(this.candidates, { limit: this.limit });
      if (this.stopped) return;
      saveUniverse(this.file, data); this.currentData = data; this.onUpdate(data); delay = nextUniverseRefresh();
    } catch { this.onError('Dhan stock directory unavailable; retaining unexpired cached metadata'); delay = 30 * 60000; }
    this.refreshing = false;
    if (!this.stopped) this.timer = setTimeout(() => this.refresh(), delay);
  }
  roll(now = Date.now()) {
    if (this.stopped || !this.candidates) return;
    try {
      const data = parseUniverse(this.candidates, { now, limit: this.limit });
      if (JSON.stringify(data.instruments) === JSON.stringify(this.currentData?.instruments)) return;
      saveUniverse(this.file, data); this.currentData = data; this.onUpdate(data);
    } catch { this.onError('Dhan stock rollover awaits directory refresh'); }
  }
  stop() { this.stopped = true; clearTimeout(this.timer); clearInterval(this.rollTimer); }
}
