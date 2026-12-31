// Backfill process. Spawned by the server under `nice -n 19 ionice -c3` and additionally throttled to a
// CPU-time budget, so it never competes with live ingest, MotiveWave or the detectors.
//   1. retention cleanup (hourly)
//   2. trades from the orderflow store (/home/hermes/orderflow/data/trades.db, read-only, incremental by rowid)
//   3. trades from bigtrades-tap extracted segment files (older days; read-only), newest first
//   4. heatmap (+ trades) from closed .jsonl.gz segments of the live contracts, newest first, last N hours
//   5. heatmap (+ trades) from the probe-zstd day packs (older UTC days), newest day first (zst-history.js)
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CONFIG, META, rootOf, tickOf } from './config.js';
import { openDb, kvGet } from './db.js';
import { BackgroundStore } from './background-store.js';
import { LineSplitter } from './lines.js';
import { StreamProcessor } from './processor.js';
import { GzReader } from './segreader.js';
import { listFolders, listSegments, activeContracts, FOLDER_RE } from './probe.js';
import { listArchives, replayArchive, procCpuMs } from './zst-history.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!process.send) throw new Error('backfill must be launched by the chart server');
const db = openDb({ readOnly: true });
const store = new BackgroundStore();
const isDone = db.prepare('SELECT done FROM files WHERE path=?');
const countSeq = db.prepare('SELECT count(*) AS n FROM trades WHERE session=? AND seq BETWEEN ? AND ?');
/** True when every trade of the batch ([.., session, seq] rows in seq order per session) is already stored. */
function tradesPresent(rows) {
  const bySession = new Map();
  for (const r of rows) {
    const s = r[6], q = r[7];
    const x = bySession.get(s);
    if (!x) bySession.set(s, { lo: q, hi: q, n: 1 }); else { x.lo = Math.min(x.lo, q); x.hi = Math.max(x.hi, q); x.n++; }
  }
  for (const [s, x] of bySession) if (countSeq.get(s, x.lo, x.hi).n !== x.n) return false;
  return true;
}

const state = {
  phase: 'starting', startedAt: Date.now(), cpuBudget: CONFIG.backfillCpu,
  retention: { lastRun: null, deleted: 0 },
  tradesDb: { imported: 0, lastRowid: 0, lastRun: null, error: null },
  extracted: { files: 0, done: 0, imported: 0, error: null },
  heat: { segments: 0, done: 0, columns: 0, oldestMs: null, current: null, error: null },
  zst: { archives: 0, done: 0, segments: 0, columns: 0, trades: 0, bytes: 0, oldestDay: null, current: null, error: null },
  errors: [],
};

function report() {
  try { if (process.send) process.send({ type: 'backfill', data: state }); } catch { /* parent gone */ }
}
function err(where, e) {
  const m = `${new Date().toISOString()} ${where}: ${e && e.message ? e.message : e}`;
  state.errors.push(m);
  if (state.errors.length > 10) state.errors.shift();
  console.error(`[backfill] ${m}`);
}

// ---------- CPU budget ----------
// Counts this process plus the zstd decompressor it is reading from (zst history), so the pair stays
// within GC_BACKFILL_CPU of one core.
let winStart = Date.now(), winCpu = process.cpuUsage();
let zstdPid = null, childBase = { pid: null, ms: 0 };
function childMs() {
  if (!zstdPid) return 0;
  const now = procCpuMs(zstdPid);
  if (childBase.pid !== zstdPid) childBase = { pid: zstdPid, ms: now };
  return now - childBase.ms;
}
async function throttle() {
  const wall = Date.now() - winStart;
  if (wall < 50) return;
  const c = process.cpuUsage(winCpu);
  const cpuMs = (c.user + c.system) / 1000 + childMs();
  const budget = Math.max(0.02, CONFIG.backfillCpu);
  const needWall = cpuMs / budget;
  if (needWall > wall) await sleep(Math.min(5000, needWall - wall));
  if (wall > 2000) {
    winStart = Date.now(); winCpu = process.cpuUsage();
    if (zstdPid) childBase = { pid: zstdPid, ms: procCpuMs(zstdPid) };
  }
}

const cutoff = () => Date.now() - CONFIG.retentionDays * 86400e3;

// ---------- 1. retention ----------
async function retention() {
  try {
    const symbols = db.prepare('SELECT sym FROM trades UNION SELECT sym FROM sec UNION SELECT sym FROM min UNION SELECT sym FROM heat UNION SELECT sym FROM broker_min').all().map(r => r.sym);
    const stocks = symbols.filter(sym => /^(EQ|FUT):/.test(sym));
    const others = symbols.filter(sym => !/^(EQ|FUT):/.test(sym));
    const n = await store.retain(others, cutoff()) + await store.retain(stocks, Date.now() - CONFIG.retentionDaysDhanStocks * 86400e3);
    state.retention = { lastRun: Date.now(), deleted: state.retention.deleted + n };
  } catch (e) { err('retention', e); }
}

// ---------- 2. orderflow trades.db ----------
async function importTradesDb() {
  if (!fs.existsSync(CONFIG.tradesDb)) return;
  let src;
  try {
    src = new DatabaseSync(CONFIG.tradesDb, { readOnly: true, timeout: 5000 });
    const q = src.prepare('SELECT rowid, contract, ts, price, vol, buy, oid, agg, session, seq FROM trades WHERE rowid > ? ORDER BY rowid LIMIT 5000');
    q.setReturnArrays(true);
    let last = kvGet(db, 'tradesdb.rowid', 0);
    const cut = cutoff();
    for (;;) {
      const rows = q.all(last);
      if (!rows.length) break;
      const batch = [];
      for (const [rowid, contract, ts, price, vol, buy, oid, agg, session, seq] of rows) {
        last = rowid;
        if (!META[rootOf(contract)] || ts < cut || !(price > 0) || !(vol > 0)) continue;
        batch.push([contract, ts, price, vol, buy ? 1 : -1, agg ?? null, oid ?? null, session, seq]);
      }
      batch.sort((a, b) => a[1] - b[1]);
      state.tradesDb.imported += await store.trades(batch);
      await store.progress('tradesdb.rowid', last);
      state.tradesDb.lastRowid = last;
      await throttle();
    }
    state.tradesDb.lastRun = Date.now();
    state.tradesDb.error = null;
  } catch (e) {
    state.tradesDb.error = String(e.message || e);
    err('trades.db', e);
  } finally {
    try { if (src) src.close(); } catch { /* closed */ }
  }
}

/** A finished file whose writer crashed may end without a newline; its last line still counts (as in zst-history.js). */
function lastLine(sp, proc) {
  if (sp.rest) proc.line(sp.rest, 0, sp.rest.length);
  sp.reset();
}

// ---------- 3. extracted trade files ----------
const XT_RE = /^(\d{4}-\d{2}-\d{2})-([0-9a-f-]{36})-(\d+)\.trades$/;
async function importExtracted(maxDays = CONFIG.retentionDays) {
  const dir = CONFIG.extractedTradesDir;
  if (!fs.existsSync(dir)) return;
  const cutDate = new Date(Math.max(cutoff(), Date.now() - maxDays * 86400e3) - 86400e3).toISOString().slice(0, 10);
  const list = [];
  for (const folder of fs.readdirSync(dir)) {
    const m = FOLDER_RE.exec(folder);
    if (!m || !META[rootOf(m[1])]) continue;
    let names;
    try { names = fs.readdirSync(path.join(dir, folder)); } catch { continue; }
    const set = new Set(names);
    for (const n of names) {
      const x = XT_RE.exec(n);
      if (!x || x[1] < cutDate) continue;
      list.push({ file: path.join(dir, folder, n), contract: m[1], date: x[1], seg: +x[3], closed: set.has(`${n}.done`) });
    }
  }
  list.sort((a, b) => (b.date.localeCompare(a.date)) || b.seg - a.seg);
  state.extracted.files = list.length;
  let done = 0;
  for (const f of list) {
    const r = isDone.get(f.file);
    if (r && r.done) { done++; continue; }
    try {
      const st = fs.statSync(f.file);
      if (!f.closed && Date.now() - st.mtimeMs < 3600e3) continue; // still being extracted from a live segment
      const proc = new StreamProcessor({ contract: f.contract, tick: tickOf(f.contract), heatRange: CONFIG.heatRangeTicks });
      const sp = new LineSplitter();
      const fd = fs.openSync(f.file, 'r');
      const buf = Buffer.allocUnsafe(1 << 20);
      let pos = 0;
      try {
        for (;;) {
          const n = fs.readSync(fd, buf, 0, buf.length, pos);
          if (n <= 0) break;
          pos += n;
          sp.push(buf.subarray(0, n), (b, s, e) => proc.line(b, s, e));
          const rows = proc.drainTrades();
          if (rows.length >= 5000) state.extracted.imported += await store.trades(rows.map((t) => [f.contract, ...t]));
          else if (rows.length) proc.trades.push(...rows);
          await throttle();
        }
        lastLine(sp, proc);
        const rows = proc.drainTrades();
        if (rows.length) state.extracted.imported += await store.trades(rows.map((t) => [f.contract, ...t]));
      } finally {
        fs.closeSync(fd);
      }
      await store.done(f.file, 'xtrades');
      done++;
      state.extracted.done = done;
      if (done % 20 === 0) report();
    } catch (e) {
      state.extracted.error = String(e.message || e);
      err(`extracted ${f.file}`, e);
    }
  }
  state.extracted.done = done;
}

// ---------- 4. heatmap from closed gz segments ----------
async function heatBackfill() {
  const live = new Set(Object.values(activeContracts()));
  const since = Date.now() - CONFIG.heatBackfillHours * 3600e3;
  const list = [];
  for (const f of listFolders()) {
    if (!live.has(f.contract)) continue;
    for (const s of listSegments(f.dir)) {
      if (!s.gz || s.jsonl) continue; // only closed, verified .gz (the .jsonl is gone once the .gz is final)
      let m;
      try { m = fs.statSync(s.gz).mtimeMs; } catch { continue; }
      if (m < since) continue;
      list.push({ ...s, contract: f.contract, mtime: m });
    }
  }
  list.sort((a, b) => b.mtime - a.mtime);
  state.heat.segments = list.length;
  let done = 0;
  for (const s of list) {
    const r = isDone.get(s.gz);
    if (r && r.done) { done++; continue; }
    state.heat.current = path.basename(s.gz);
    try {
      await processGz(s);
      await store.done(s.gz, 'gz');
      done++;
      state.heat.done = done;
      state.heat.oldestMs = state.heat.oldestMs ? Math.min(state.heat.oldestMs, s.mtime) : s.mtime;
      report();
    } catch (e) {
      state.heat.error = String(e.message || e);
      err(`heat ${s.gz}`, e);
    }
  }
  state.heat.done = done;
  state.heat.current = null;
}

async function processGz(s) {
  let cols = [];
  const proc = new StreamProcessor({
    contract: s.contract, tick: tickOf(s.contract), heatRange: CONFIG.heatRangeTicks,
    keepOrders: false, maxIdx: 600, onColumn: (c) => cols.push(c), // heat only: ±400 ticks never needs more rows
  });
  const sp = new LineSplitter();
  const rd = new GzReader(s.gz);
  const flush = async () => {
    const rows = proc.drainTrades();
    if (rows.length) await store.trades(rows.map((t) => [s.contract, ...t]));
    if (cols.length) { await store.heat(s.contract, cols); state.heat.columns += cols.length; cols = []; }
  };
  try {
    for (;;) {
      const chunk = await rd.read();
      if (!chunk) break;
      sp.push(chunk, (b, st, e) => proc.line(b, st, e));
      if (cols.length >= 120 || proc.trades.length >= 5000) await flush();
      await throttle();
    }
    if (rd.error) throw rd.error;
    lastLine(sp, proc);
    proc.flushColumn();
    await flush();
  } finally {
    rd.close();
  }
}

// ---------- 5. heatmap from the probe-zstd day packs ----------
async function zstHistory() {
  const z = state.zst;
  try {
    const live = new Set(Object.values(activeContracts()));
    const since = new Date(Math.max(cutoff(), Date.now() - CONFIG.zstHeatDays * 86400e3)).toISOString().slice(0, 10);
    const list = listArchives(CONFIG.archiveDir, live, since);
    z.archives = list.length;
    let done = 0;
    for (const a of list) {
      try {
        const r = await replayArchive(a, {
          store, state: z, throttle, tradesPresent,
          isDone: (key) => { const x = isDone.get(key); return !!(x && x.done); },
          onChild: (pid) => { zstdPid = pid; },
        });
        done++;
        z.done = done;
        if (r.processed) z.oldestDay = !z.oldestDay || a.date < z.oldestDay ? a.date : z.oldestDay;
        report();
      } catch (e) {
        z.error = `${path.basename(a.file)}: ${e.message || e}`;
        err(`zst ${a.file}`, e);
      }
    }
    z.current = null;
  } catch (e) {
    z.error = String(e.message || e);
    err('zst', e);
  }
}

// ---------- main loop ----------
async function main() {
  console.log(`[backfill] started pid ${process.pid}, cpu budget ${CONFIG.backfillCpu} core`);
  let lastRetention = 0;
  for (;;) {
    try {
      if (Date.now() - lastRetention > 3600e3) { state.phase = 'retention'; report(); await retention(); lastRetention = Date.now(); }
      state.phase = 'trades.db'; report();
      await importTradesDb();
      state.phase = 'extracted (recent)'; report();
      await importExtracted(2);          // enough for prevClose and today's session first
      state.phase = 'heatmap'; report();
      await heatBackfill();
      state.phase = 'extracted'; report();
      await importExtracted();
      state.phase = 'zst heatmap'; report();
      await zstHistory();
      state.phase = 'idle'; report();
    } catch (e) {
      err('loop', e);
    }
    await sleep(5 * 60e3);
  }
}

process.on('disconnect', () => process.exit(0)); // parent died
process.on('uncaughtException', (e) => { err('uncaught', e); });
process.on('unhandledRejection', (e) => { err('unhandled', e); });
setInterval(report, 5000).unref();
main();
