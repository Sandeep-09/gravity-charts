import { sessionStart } from './time.js';
import { istDate } from './nse-session.js';
import { stockInstruments, refreshRegistry } from './registry.js';
// Live ingest worker thread: follows every live DataProbe instance folder of the active contracts,
// rebuilds the L3 book per folder, stores trades + 1 s heatmap columns, and streams updates to the
// main thread. Never throws out of its loops: every failure is logged and retried.
import fs from 'node:fs';
import { parentPort } from 'node:worker_threads';
import { CONFIG, tickOf } from './config.js';
import { openDb, TradeWriter, HeatWriter, kvGet, kvSet, tx } from './db.js';
import { LineSplitter } from './lines.js';
import { StreamProcessor } from './processor.js';
import { JsonlReader, GzReader } from './segreader.js';
import { listFolders, listSegments, activeContracts, snapshotPath, mtimeMs } from './probe.js';
import { BackgroundWriter } from './background-store.js';
import { DhanFeed } from './dhan.js';
import { IndexPriceWriter } from './index-price-store.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const yieldNow = () => new Promise((r) => setImmediate(r));
const LIVE_SNAPSHOT_MS = 3 * 60e3;    // a folder is live while its status snapshot was written this recently
const RETIRE_IDLE_MS = 10 * 60e3;     // stop following a folder idle this long when a newer one exists
const MAX_BACKLOG_SEGMENTS = 3;       // after a long restart, skip to the newest segment (backfill covers the gap)
const STEP_BYTES = 4 << 20;

const errors = [];
function logErr(where, e) {
  const msg = `${new Date().toISOString()} ${where}: ${e && e.message ? e.message : e}`;
  errors.push(msg);
  if (errors.length > 20) errors.shift();
  console.error(`[ingest] ${msg}`);
}
const post = (m) => { try { parentPort.postMessage(m); } catch (e) { logErr('post', e); } };

const db = openDb({ busyTimeoutMs: 25 });
const tradeWriter = new TradeWriter(db, tickOf);
const heatWriter = new HeatWriter(db);
const backgroundWriter = new BackgroundWriter(db, { trades: tradeWriter, heat: heatWriter });
const backgroundQueue = [];
let backgroundScheduled = false, stopping = false;
let backgroundNotBefore = 0;
let threadCpuAt = Date.now(), threadCpu = process.threadCpuUsage?.();
setInterval(() => {
  if (!threadCpu) return;
  const elapsed = process.threadCpuUsage(threadCpu), now = Date.now();
  storage.ingestCpuPct = (elapsed.user + elapsed.system) / 1000 / (now - threadCpuAt) * 100;
  threadCpu = process.threadCpuUsage(); threadCpuAt = now;
}, 5000).unref();
const storage = { writer: 'ingest', backgroundCommitted: 0, backgroundErrors: 0, backgroundMaxMs: 0 };
const markDone = db.prepare("INSERT INTO files(path,kind,done,t) VALUES(?, 'gz', 1, ?) ON CONFLICT(path) DO UPDATE SET done=1, t=excluded.t");

let contracts = activeContracts();             // {NQ:'NQZ6',...}
let liveSet = new Set([...Object.values(contracts), ...stockInstruments().map(i => i.id)]);
const followers = new Map();                   // folder -> Follower
const retired = new Set();
let tradeQueue = [];                           // [sym, ts, price, size, side, agg, oid, session, seq]
const heatQueue = new Map();                   // sym -> [col]
let bookDepth = 200;
const lastBookVersion = new Map();
const xcheck = new Map();                      // sym -> stats
const snapInfo = new Map();                    // sym -> {dropped, writtenAt, ...}
const insertBrokerMinute = db.prepare('INSERT OR REPLACE INTO broker_min(sym,t,o,h,l,c,v,oi) VALUES(?,?,?,?,?,?,?,?)');
const indexPriceWriter = new IndexPriceWriter(db);
const capturedDay = db.prepare('SELECT MIN(t) AS first, COALESCE(SUM(bv+sv),0) AS volume, COALESCE(SUM(bv-sv),0) AS delta FROM min WHERE sym=? AND t>=?');
const dhan = CONFIG.dhanEnabled ? new DhanFeed({
  pins: kvGet(db, 'dhan:pins') || [],
  onState: s => {
    if (s.instrument.kind === 'INDEX') return;
    const now = Date.now(), day = capturedDay.get(s.symbol, sessionStart(now, s.symbol));
    Object.assign(s.state, { date: istDate(now), recordingStartedAt: day.first, capturedVolume: day.volume, dayDelta: day.delta, cvdCaptured: day.delta, gaps: kvGet(db, 'dhan:gaps:' + s.symbol) || [] });
  },
  onGap: (sym, gaps) => kvSet(db, 'dhan:gaps:' + sym, gaps),
  onTrades: (sym, rows) => {
    for (const r of rows) tradeQueue.push([sym, ...r]);
    post({ type: 'trades', sym, rows: rows.map(r => r.slice(0, 6)) });
  },
  onPrice: (sym, payload) => {
    indexPriceWriter.write(sym,payload);
    post({type:'price',sym,...payload});
  },
  onBook: (sym, s) => post({ type: 'book', sym, ...s }),
  onHeat: (sym, col) => {
    let q = heatQueue.get(sym); if (!q) heatQueue.set(sym, q = []);
    q.push(col); post({ type: 'heat', sym, col });
  },
  onCandles: (sym, rows) => tx(db, () => { for (const row of rows) insertBrokerMinute.run(sym, ...row); }),
  onInstrument: () => { refreshRegistry(true); contracts = activeContracts(); liveSet = new Set([...Object.values(contracts), ...stockInstruments().map(i => i.id)]); },
  onError: message => logErr('dhan', message),
}) : null;

class Follower {
  constructor(f) {
    Object.assign(this, f);                    // folder, contract, inst, dir
    this.proc = new StreamProcessor({
      contract: f.contract, tick: tickOf(f.contract), heatRange: CONFIG.heatRangeTicks, ring: true,
      onColumn: (col) => this.onColumn(col),
    });
    this.splitter = new LineSplitter();
    this.reader = null;
    this.cur = null;            // current segment descriptor
    this.lastFinished = null;   // {session, seg}
    this.offset = 0;            // bytes of complete lines processed in the current segment
    this.streamPos = 0;
    this.replayUntil = 0;       // lines before this offset were processed before a restart
    this.fromStart = true;
    this.lastDataAt = Date.now();
    this.stopped = false;
    this.bytes = 0;
    this.started = Date.now();
  }

  isActive() {
    return activeFollower(this.contract) === this;
  }

  onColumn(col) {
    if (!this.isActive()) return;
    let q = heatQueue.get(this.contract);
    if (!q) heatQueue.set(this.contract, (q = []));
    q.push(col);
    post({ type: 'heat', sym: this.contract, col: { t: col.t, lo: col.lo, hi: col.hi, b: col.b, a: col.a } });
  }

  /** Choose and open the next segment. Returns false when there is nothing to read yet. */
  open() {
    const segs = listSegments(this.dir);
    if (!segs.length) return false;
    let pick = null;
    if (this.lastFinished) {
      const lf = this.lastFinished;
      const idx = segs.findIndex((s) => s.session === lf.session && s.seg === lf.seg);
      pick = idx >= 0 ? segs[idx + 1] : segs.find((s) => s.session !== lf.session || s.seg > lf.seg);
      if (!pick) return false;
    } else {
      const saved = kvGet(db, `follow:${this.folder}`);
      const newest = segs[segs.length - 1];
      let start = null;
      if (saved) {
        const idx = segs.findIndex((s) => s.session === saved.session && s.seg === saved.seg);
        if (idx >= 0 && segs.length - 1 - idx <= MAX_BACKLOG_SEGMENTS) start = segs[idx];
        if (start) this.replayUntil = saved.offset || 0;
      }
      pick = start || newest;
    }
    const file = pick.jsonl || pick.gz;
    try {
      this.reader = pick.jsonl ? new JsonlReader(pick.jsonl) : new GzReader(pick.gz);
    } catch (e) {
      if (pick.jsonl && pick.gz) { this.reader = new GzReader(pick.gz); } // rotated between readdir and open
      else if (e.code === 'ENOENT') return false;                             // rotated: retry next poll
      else throw e;
    }
    this.cur = pick;
    this.file = file;
    this.offset = 0;
    this.streamPos = 0;
    this.splitter.reset();
    this.fromStart = true;
    if (this.reader.gz && pick.jsonl) this.file = pick.gz;
    return true;
  }

  finishSegment() {
    const cur = this.cur;
    const failed = this.reader?.error; // advance past a bad gzip, but leave it eligible for backfill
    if (this.reader) this.reader.close();
    this.reader = null;
    if (!cur) return;
    if (this.fromStart && !failed) {
      const gz = (cur.jsonl ? `${cur.jsonl}.gz` : cur.gz);
      flushTrades(); flushHeat();
      if (!writesPending()) {
        try { markDone.run(gz, Date.now()); } catch (e) { logErr('markDone', e); }
      }
    }
    this.lastFinished = { session: cur.session, seg: cur.seg };
    this.replayUntil = 0;
    this.cur = null;
  }

  async step() {
    if (!this.reader && !this.open()) return false;
    let n = 0;
    while (n < STEP_BYTES) {
      const chunk = await this.reader.read();
      if (!chunk) break;
      n += chunk.length;
      this.splitter.push(chunk, (buf, s, e) => this.proc.line(buf, s, e));
      this.streamPos += chunk.length;
      this.offset = this.streamPos - this.splitter.pending();
      this.drain();
    }
    if (n > 0) { this.lastDataAt = Date.now(); this.bytes += n; return true; }
    // End of available data.
    if (this.reader.gz) {
      if (this.reader.error) logErr(`gz ${this.file}`, this.reader.error);
      this.proc.segEnded = false;
      this.finishSegment();
      return true;
    }
    if (this.proc.segEnded) {
      this.proc.segEnded = false;
      this.finishSegment();
      return true;
    }
    // No segment_end yet: move on only if the writer clearly moved to a newer segment.
    if (Date.now() - this.lastDataAt > 15000) {
      const segs = listSegments(this.dir);
      const i = segs.findIndex((s) => s.session === this.cur.session && s.seg === this.cur.seg);
      if (i >= 0 && i < segs.length - 1) { this.finishSegment(); return true; }
    }
    return false;
  }

  drain() {
    const rows = this.proc.drainTrades();
    if (!rows.length) return;
    for (const r of rows) tradeQueue.push([this.contract, ...r]);
    const live = this.offset > this.replayUntil;
    const act = activeFollower(this.contract);
    if (live && (act === this || !act)) post({ type: 'trades', sym: this.contract, rows: rows.map((r) => r.slice(0, 6)) });
  }

  async run() {
    while (!this.stopped) {
      let progressed = false;
      try {
        progressed = await this.step();
      } catch (e) {
        logErr(`follow ${this.folder}`, e);
        try { if (this.reader) this.reader.close(); } catch { /* ignore */ }
        this.reader = null;
        await sleep(1000);
      }
      if (progressed) await yieldNow(); else await sleep(CONFIG.pollMs);
    }
    if (this.reader) this.reader.close();
  }

  progress() {
    return this.cur ? { session: this.cur.session, seg: this.cur.seg, offset: this.offset, file: this.file } : null;
  }
}

function activeFollower(contract) {
  let best = null;
  for (const f of followers.values()) {
    if (f.contract !== contract || !f.proc.book.known) continue;
    if (!best || f.proc.lastMs > best.proc.lastMs + 5000 || (f.proc.lastMs >= best.proc.lastMs - 5000 && f.started > best.started)) best = f;
  }
  return best;
}

// ---------------- discovery ----------------
function discover() {
  try {
    contracts = activeContracts();
    liveSet = new Set([...Object.values(contracts), ...stockInstruments().map(i => i.id)]);
    const now = Date.now();
    for (const f of listFolders()) {
      if (!liveSet.has(f.contract) || followers.has(f.folder) || retired.has(f.folder)) continue;
      const snapAge = now - mtimeMs(snapshotPath(f.folder));
      if (snapAge > LIVE_SNAPSHOT_MS) {
        // No fresh status snapshot: follow only if a .jsonl in it is still growing.
        const segs = listSegments(f.dir);
        const last = segs[segs.length - 1];
        if (!last || !last.jsonl || now - mtimeMs(last.jsonl) > LIVE_SNAPSHOT_MS) continue;
      }
      const fl = new Follower(f);
      followers.set(f.folder, fl);
      console.log(`[ingest] following ${f.folder}`);
      fl.run();
    }
    // Retire idle folders that have a newer sibling.
    for (const fl of followers.values()) {
      if (now - fl.lastDataAt < RETIRE_IDLE_MS) continue;
      const newer = [...followers.values()].some((o) => o !== fl && o.contract === fl.contract && o.lastDataAt > fl.lastDataAt);
      if (newer || !liveSet.has(fl.contract)) {
        fl.stopped = true;
        followers.delete(fl.folder);
        retired.add(fl.folder);
        console.log(`[ingest] retired ${fl.folder}`);
      }
    }
  } catch (e) {
    logErr('discover', e);
  }
}

// ---------------- writers ----------------
function flushTrades() {
  if (!tradeQueue.length) return;
  const batch = tradeQueue;
  tradeQueue = [];
  try {
    const started = performance.now();
    tradeWriter.insert(batch);
    storage.lastTradeCommitMs = performance.now() - started;
    storage.maxTradeCommitMs = Math.max(storage.maxTradeCommitMs || 0, storage.lastTradeCommitMs);
    storage.lastTradeBatchRows = batch.length;
  } catch (e) {
    logErr('trade insert', e);
    if (batch.length + tradeQueue.length < 500000) tradeQueue = batch.concat(tradeQueue); // retry next time
  }
}

function flushHeat() {
  for (const [sym, cols] of heatQueue) {
    if (!cols.length) continue;
    heatQueue.set(sym, []);
    try {
      heatWriter.write(sym, cols, true);
    } catch (e) {
      logErr('heat write', e);
      const q = heatQueue.get(sym);
      if (q.length + cols.length < 3600) heatQueue.set(sym, cols.concat(q));
    }
  }
}

function writesPending() {
  return tradeQueue.length > 0 || [...heatQueue.values()].some((cols) => cols.length > 0);
}

function scheduleBackground(delay = 0) {
  if (backgroundScheduled || stopping || !backgroundQueue.length) return;
  backgroundScheduled = true;
  delay = Math.max(delay, backgroundNotBefore - performance.now());
  const run = () => {
    backgroundScheduled = false;
    if (stopping || !backgroundQueue.length) return;
    // Finish live writes first; each background request is bounded and gets one event-loop turn.
    flushTrades(); flushHeat();
    if (writesPending()) { scheduleBackground(100); return; }
    const m = backgroundQueue.shift(), start = performance.now();
    try {
      const data = backgroundWriter.apply(m.op, m.args);
      storage.backgroundCommitted++;
      post({ type: 'writeRes', id: m.id, data });
    } catch (e) {
      storage.backgroundErrors++;
      logErr('backfill write', e);
      post({ type: 'writeRes', id: m.id, error: String(e.message || e) });
    }
    const elapsed = performance.now() - start;
    storage.backgroundMaxMs = Math.max(storage.backgroundMaxMs, Math.round(elapsed));
    // Commit work now runs here, so the child's CPU throttle alone is insufficient.
    // Charge its wall time against the background budget before accepting the next batch.
    const budget = Math.max(0.02, Math.min(1, CONFIG.backfillCpu));
    backgroundNotBefore = performance.now() + elapsed * (1 / budget - 1);
    scheduleBackground();
  };
  if (delay) setTimeout(run, delay); else setImmediate(run);
}

function saveProgress() {
  // A cursor acknowledges committed processing, rather than just reading bytes.
  if (writesPending()) return;
  try {
    tx(db, () => {
      for (const fl of followers.values()) {
        const p = fl.progress();
        if (p) kvSet(db, `follow:${fl.folder}`, p);
      }
    });
  } catch (e) {
    logErr('progress', e);
  }
}

function postBooks() {
  for (const sym of liveSet) {
    const fl = activeFollower(sym);
    if (!fl) continue;
    const b = fl.proc.book;
    if (lastBookVersion.get(sym) === b.version) continue;
    lastBookVersion.set(sym, b.version);
    const s = b.snapshot(bookDepth, false);
    post({ type: 'book', sym, ts: s.ts, bids: s.bids, asks: s.asks });
  }
}

// ---------------- cross-check with the probe's status snapshot ----------------
const pendingChecks = new Map(); // sym -> [{target, bids, asks, at}]
const RACE_MS = 1000; // the probe rewrites its snapshot once a second
let lastMismatchLog = new Map();

function cmpSide(ours, theirs, tick) {
  const n = Math.min(20, theirs.length);
  for (let i = 0; i < n; i++) {
    const o = ours[i], t = theirs[i];
    if (!o) return `level ${i} missing (probe ${t.price}x${t.size})`;
    if (o[0] !== Math.round(t.price / tick) || o[1] !== t.size) return `level ${i}: ours ${(o[0] * tick).toFixed(2)}x${o[1]} probe ${t.price}x${t.size}`;
  }
  return null;
}

async function crossCheck() {
  for (const sym of liveSet) {
    const fl = activeFollower(sym);
    if (!fl) continue;
    let st = xcheck.get(sym);
    if (!st) xcheck.set(sym, (st = { checks: 0, ok: 0, snapshotRace: 0, mismatch: 0, unmatched: 0, raceOffsets: { le100: 0, le500: 0, le1000: 0, gt1000: 0 }, last: null, lastRace: null, lastMismatch: null }));
    try {
      const snap = JSON.parse(await fs.promises.readFile(snapshotPath(fl.folder), 'utf8'));
      const er = snap.event_recorder || {};
      snapInfo.set(sym, {
        folder: fl.folder, writtenAt: snap.written_at_ms, dropped: er.dropped_callbacks ?? null,
        callbacks: er.callbacks ?? null, persisted: er.persisted_callbacks ?? null, l2: snap.l2_status, lastError: snap.last_error || '',
      });
      if (snap.instance === fl.inst && Array.isArray(snap.bids) && snap.last_depth_received_at_ms) {
        let q = pendingChecks.get(sym);
        if (!q) pendingChecks.set(sym, (q = []));
        q.push({ target: snap.last_depth_received_at_ms, bids: snap.bids, asks: snap.asks || [], at: Date.now() });
        if (q.length > 10) q.shift();
      }
    } catch (e) {
      if (e.code !== 'ENOENT') st.lastReadError = String(e.message || e);
    }
    const q = pendingChecks.get(sym) || [];
    const keep = [];
    const tick = tickOf(sym);
    for (const c of q) {
      // Wait until we have read RACE_MS past the snapshot's depth time (the race window below needs it).
      if (fl.proc.lastMs <= c.target + RACE_MS) { if (Date.now() - c.at < 30000) keep.push(c); else st.unmatched++; continue; }
      const r = fl.proc.ringAsOf(c.target);
      if (!r) { st.unmatched++; continue; }
      st.checks++;
      const cmp = (x) => cmpSide(x.bids, c.bids, tick) || cmpSide(x.asks, c.asks, tick);
      const why = cmp(r);
      st.last = { at: c.target, ok: !why };
      if (!why) { st.ok++; continue; }
      // The probe reads last_depth_received_at_ms and its bids/asks at slightly different moments, so a
      // snapshot can already show the next book. If our book matches it within RACE_MS, that is the probe's
      // snapshot race, not a divergence of our book.
      // Either direction: the snapshot's book can also lag its own last_depth_received_at_ms stamp. Find the
      // closest book in the ring (several seconds) that equals the snapshot.
      let best = null;
      for (const x of fl.proc.ring) if (x !== r && !cmp(x) && (best === null || Math.abs(x.ms - c.target) < Math.abs(best - c.target))) best = x.ms;
      const off = best === null ? null : best - c.target;
      if (off !== null) { const k = Math.abs(off) <= 100 ? 'le100' : Math.abs(off) <= 500 ? 'le500' : Math.abs(off) <= RACE_MS ? 'le1000' : 'gt1000'; st.raceOffsets[k]++; }
      if (off !== null && Math.abs(off) <= RACE_MS) { st.snapshotRace++; st.lastRace = { at: c.target, offsetMs: off, why }; continue; }
      {
        st.mismatch++;
        st.lastMismatch = { at: c.target, why, nearestMatchMs: off };
        const lm = lastMismatchLog.get(sym) || 0;
        if (Date.now() - lm > 60000) { lastMismatchLog.set(sym, Date.now()); console.warn(`[ingest] book cross-check mismatch ${sym} @${c.target}: ${why}`); }
      }
    }
    pendingChecks.set(sym, keep);
  }
}

// ---------------- status ----------------
function status() {
  const out = {};
  const now = Date.now();
  for (const sym of liveSet) {
    if (dhan?.get(sym)) {
      out[sym] = { ...dhan.status(sym), readBehindBytes: 0, followers: [] };
      continue;
    }
    const fl = activeFollower(sym) || [...followers.values()].find((f) => f.contract === sym) || null;
    const p = fl ? fl.proc : null;
    const bb = p && p.book.known ? p.book.bestBid() : null, ba = p && p.book.known ? p.book.bestAsk() : null;
    out[sym] = {
      instance: fl ? fl.inst : null,
      folder: fl ? fl.folder : null,
      session: p ? p.session || (fl.cur && fl.cur.session) || null : null,
      segment: fl && fl.cur ? fl.cur.seg : null,
      lastEventMs: p ? p.lastMs : null,
      lastEventAgeMs: p && p.lastMs ? now - p.lastMs : null,
      bookKnown: p ? p.book.known : false,
      bookLevels: p ? p.book.levelCount() : 0,
      bestBidPt: bb ? bb.pt : null,
      bestAskPt: ba ? ba.pt : null,
      readBehindBytes: fl && fl.reader ? fl.reader.behind() : 0,
      counts: p ? p.counts : null,
      checkpointCheck: p ? p.checkpointCheck || null : null,
      followers: [...followers.values()].filter((f) => f.contract === sym).map((f) => ({ folder: f.folder, segment: f.cur ? f.cur.seg : null, lastEventMs: f.proc.lastMs, bytes: f.bytes })),
      probe: snapInfo.get(sym) || null,
      crossCheck: xcheck.get(sym) || null,
      queue: { trades: tradeQueue.length, heat: (heatQueue.get(sym) || []).length },
    };
  }
  return { symbols: out, contracts, dhan: dhan?.diagnostics() || null, watchlist: dhan?.watchlist() || [], errors: errors.slice(-10), storage: { ...storage, backgroundQueued: backgroundQueue.length } };
}

// ---------------- messages from main ----------------
parentPort.on('message', (m) => {
  try {
    if (m.type === 'writeReq') {
      if (stopping || backgroundQueue.length >= 8) return post({ type: 'writeRes', id: m.id, error: 'backfill writer unavailable; retry later' });
      backgroundQueue.push(m);
      scheduleBackground();
    } else if (m.type === 'bookReq') {
      if (dhan?.get(m.sym)) return post({ type: 'bookRes', id: m.id, data: dhan.snapshot(m.depth, !!m.orders, m.sym) });
      const fl = activeFollower(m.sym);
      if (!fl) return post({ type: 'bookRes', id: m.id, data: null });
      const s = fl.proc.book.snapshot(m.depth, !!m.orders);
      post({ type: 'bookRes', id: m.id, data: s });
    } else if (m.type === 'dhanInterest') {
      if (m.pins) kvSet(db, 'dhan:pins', m.pins);
      dhan?.setInterest({ ...m, pins: m.pins || kvGet(db, 'dhan:pins') || [] });
    } else if (m.type === 'depth') {
      bookDepth = Math.max(20, Math.min(2000, m.n | 0));
    } else if (m.type === 'shutdown') {
      stopping = true;
      dhan?.stop();
      for (const job of backgroundQueue.splice(0)) post({ type: 'writeRes', id: job.id, error: 'ingest writer shutting down' });
      for (const fl of followers.values()) fl.stopped = true;
      flushTrades();
      flushHeat();
      saveProgress();
      post({ type: 'bye' });
      setTimeout(() => process.exit(0), 50);
    }
  } catch (e) {
    logErr('message', e);
    if (m && m.id) post({ type: m.type === 'writeReq' ? 'writeRes' : 'bookRes', id: m.id, data: null, error: String(e.message || e) });
  }
});

discover();
if (dhan) dhan.start().then(() => dhan.setInterest({ pins: kvGet(db, 'dhan:pins') || [] })).catch(() => logErr('dhan', 'Dhan feed startup failed'));
setInterval(discover, 2000);
setInterval(flushTrades, 200);
setInterval(flushHeat, 5000);
setInterval(saveProgress, 2000);
setInterval(postBooks, CONFIG.bookPostMs);
setInterval(() => { crossCheck().catch((e) => logErr('crosscheck', e)); }, 5000);
setInterval(() => post({ type: 'status', data: status() }), 1000);
console.log('[ingest] worker started', JSON.stringify(contracts));
