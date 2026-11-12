// Heatmap (and trade) history from the probe-zstd day packs.
//
// probe-zstd (archive-probe-events.py, daily 06:30 IST) packs each finished UTC day of an instance folder into
//   /home/hermes/probe-archive/events/<SYM-inst>/<UTC date>-<session>.jsonl.zst          (zstd -15 --long=30)
//   /home/hermes/probe-archive/events/<SYM-inst>/<UTC date>-<session>.jsonl.manifest.json
// The .zst is the raw JSONL of the day's segments concatenated in segment order; the manifest lists each
// segment's original file name and uncompressed byte length, so segment boundaries in the stream are exact.
// The originals are deleted after verification, so these packs are the only copy of older days.
//
// Read-only: archives are only ever opened for reading (zstd -dc to a pipe). Segments already covered by
// live ingest or the .gz backfill (files table) are decompressed but not parsed. Each processed segment is
// marked done, so a restart only re-decompresses (cheap) up to where it stopped.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { CONFIG, tickOf } from './config.js';
import { LineSplitter } from './lines.js';
import { StreamProcessor } from './processor.js';
import { eventsDir } from './probe.js';

export const ZST_NAME = /^(\d{4}-\d{2}-\d{2})-([0-9a-f-]{36})\.jsonl\.zst$/;
const HEAT_MAX_IDX = 600; // rows are one per tick from the touch; ±400 ticks never needs more than ~400

/** Archives of the given contracts within the date window, newest UTC day first (GC before NQ on a day: it is cheaper). */
export function listArchives(root, contracts, sinceDate) {
  const out = [];
  let dirs;
  try { dirs = fs.readdirSync(root); } catch { return out; }
  for (const d of dirs) {
    const contract = d.split('-')[0];
    if (!contracts.has(contract)) continue;
    let names;
    try { names = fs.readdirSync(path.join(root, d)); } catch { continue; }
    for (const n of names) {
      const m = ZST_NAME.exec(n);
      if (!m || m[1] < sinceDate) continue;
      const manifest = path.join(root, d, n.replace(/\.zst$/, '.manifest.json'));
      if (!names.includes(path.basename(manifest))) continue; // packing still in progress or unverified
      out.push({ file: path.join(root, d, n), manifest, folder: d, contract, date: m[1], session: m[2] });
    }
  }
  out.sort((a, b) => b.date.localeCompare(a.date) || a.contract.localeCompare(b.contract) || a.file.localeCompare(b.file));
  return out;
}

/** Segment plan from a manifest: [{key, bytes}], where key matches the files table keys of live/gz ingest. */
export function readPlan(a) {
  const j = JSON.parse(fs.readFileSync(a.manifest, 'utf8'));
  if (!Array.isArray(j.segments) || !j.segments.length) throw new Error('manifest has no segments');
  let total = 0;
  const segs = j.segments.map((s) => {
    if (!(s.bytes >= 0) || !s.file) throw new Error('bad manifest segment');
    total += s.bytes;
    const file = s.file.endsWith('.jsonl') ? `${s.file}.gz` : s.file; // a crash tail packed as .jsonl
    return { key: path.join(eventsDir(), a.folder, file), bytes: s.bytes };
  });
  if (j.raw_bytes !== undefined && j.raw_bytes !== total) throw new Error('manifest byte total mismatch');
  return { segs, total };
}

/** /proc CPU time (ms) of a child process, or 0. */
export function procCpuMs(pid) {
  try {
    const f = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
    return (+f[11] + +f[12]) * 10; // clock ticks (100 Hz) -> ms
  } catch { return 0; }
}

/**
 * Replay one archive. ctx: {store, isDone(key), throttle(), state, onChild(pid|null)}.
 * Returns {processed, skipped}.
 */
export async function replayArchive(a, ctx) {
  const { segs, total } = readPlan(a);
  const todo = segs.map((s) => !ctx.isDone(s.key));
  const st = ctx.state;
  st.current = { file: path.basename(a.file), contract: a.contract, date: a.date, segments: segs.length, todo: todo.filter(Boolean).length, bytes: total, pos: 0 };
  if (!todo.some(Boolean)) return { processed: 0, skipped: segs.length };

  const child = spawn(CONFIG.zstdBin, ['-dcq', '--long=30', '--memory=1100MB', a.file], { stdio: ['ignore', 'pipe', 'pipe'] });
  ctx.onChild(child.pid);
  let stderr = '';
  child.stderr.on('data', (d) => { if (stderr.length < 2000) stderr += d; });
  const exited = new Promise((r) => child.on('close', (code, sig) => r({ code, sig })));

  let segIdx = 0, segEnd = segs[0].bytes, pos = 0, processed = 0, skipped = 0;
  let proc = null;            // carried across consecutive processed segments, so the book stays known
  let cols = [];
  const pendingDone = [];
  let committedThrough = -Infinity;
  const sp = new LineSplitter();
  const newProc = () => new StreamProcessor({
    contract: a.contract, tick: tickOf(a.contract), heatRange: CONFIG.heatRangeTicks,
    keepOrders: false, maxIdx: HEAT_MAX_IDX, onColumn: (c) => cols.push(c),
  });
  const flush = async (final = false) => {
    if (!proc) return;
    const rows = proc.drainTrades();
    // Trades are usually stored already (extracted files / trades.db): only send a batch whose (session, seq)
    // keys are not all present, so the writer is not asked to dedupe a whole day again.
    if (rows.length && !(ctx.tradesPresent && ctx.tradesPresent(rows))) st.trades += await ctx.store.trades(rows.map((t) => [a.contract, ...t]));
    if (cols.length) {
      // Send whole minutes only (the last, possibly partial minute stays until the next flush).
      const lastMin = Math.floor(cols[cols.length - 1].t / 60000) * 60000;
      const ready = final ? cols : cols.filter((c) => c.t < lastMin);
      if (ready.length) {
        cols = final ? [] : cols.filter((c) => c.t >= lastMin);
        await (ctx.store.heatBlobs ? ctx.store.heatBlobs(a.contract, ready) : ctx.store.heat(a.contract, ready));
        st.columns += ready.length;
        committedThrough = Math.max(committedThrough, ready[ready.length - 1].t);
      }
    }
    // A segment's final second can be completed by an event in the next segment,
    // and its minute may remain buffered still longer. Do not advance the durable
    // replay frontier until those columns have actually been acknowledged.
    while (pendingDone.length && (final || pendingDone[0].through <= committedThrough)) {
      await ctx.store.done(pendingDone[0].key, 'zst');
      pendingDone.shift();
    }
  };
  const endSegment = async () => {
    if (todo[segIdx]) {
      const tail = sp.rest; // a crash-tail segment may end without a newline
      if (tail && tail.length) proc.line(tail, 0, tail.length);
      sp.reset();
      const nextProcessed = segIdx + 1 < segs.length && todo[segIdx + 1];
      if (!nextProcessed) proc.flushColumn();
      pendingDone.push({ key: segs[segIdx].key, through: Math.floor(proc.lastMs / 1000) * 1000 });
      await flush(!nextProcessed);
      processed++; st.segments++;
      if (!nextProcessed) proc = null;
    } else {
      skipped++;
    }
    segIdx++;
    if (segIdx < segs.length) {
      segEnd += segs[segIdx].bytes;
      if (todo[segIdx] && !proc) proc = newProc();
    }
  };
  if (todo[0]) proc = newProc();

  try {
    for await (const chunk of child.stdout) {
      let off = 0;
      while (off < chunk.length && segIdx < segs.length) {
        const take = Math.min(chunk.length - off, segEnd - pos);
        if (todo[segIdx]) sp.push(chunk.subarray(off, off + take), (b, s, e) => proc.line(b, s, e));
        off += take; pos += take;
        if (pos === segEnd) await endSegment();
      }
      st.current.pos = pos;
      st.bytes += chunk.length;
      if (cols.length >= 120 || (proc && proc.trades.length >= 2000)) await flush();
      await ctx.throttle();
      if (ctx.stopped && ctx.stopped()) { child.kill('SIGTERM'); break; }
    }
    while (segIdx < segs.length && pos === segEnd && segs[segIdx].bytes === 0) await endSegment(); // empty trailing segments
  } finally {
    ctx.onChild(null);
    if (child.exitCode === null) child.kill('SIGTERM');
  }
  const ex = await exited;
  if (pos !== total && !(ctx.stopped && ctx.stopped())) throw new Error(`zstd stream ended at ${pos}/${total} bytes (${ex.code ?? ex.sig}) ${stderr.trim()}`);
  return { processed, skipped };
}
