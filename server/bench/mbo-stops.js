// Measures the stop-run guess on a recording, so that a person can decide whether to switch it on.
//   node bench/mbo-stops.js recording.jsonl[.gz] [more files] [--root NQ] [--tick 0.25] [--known id,id] [--set '{"stopAgeMs":10000}']
//
// It prints four things to judge by:
//   idsInOrder   do IDs rise with time at all? Well below 1 means the idea does not work on this feed.
//   aggressors   how many aggressor orders look old and were never in the book.
//   runs         bursts found, against the average found when the same labels are shuffled among the same orders.
//                About the same number means the bursts are only heavy trading.
//   newExtreme   how often a run starts beyond the high or low of the five minutes before, against all aggressor
//                orders on the same side. Stops sit beyond recent extremes, so runs should score clearly higher.
// --known takes exchange IDs of stop orders you placed yourself: the only direct proof there is.
import fs from 'node:fs';
import zlib from 'node:zlib';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { MboStream } from '../src/mbo/stream.js';
import { StopRuns } from '../src/mbo/stops.js';
import { mboSettings } from '../src/mbo/settings.js';

const LOOK_MS = 5 * 60e3, SHUFFLES = 20;
const share = (n, d) => (d ? Math.round((n / d) * 1000) / 1000 : null);

/** lines: (async) iterable of strings or buffers. */
export async function measureStops(lines, { root = 'NQ', tick = 0.25, known = [], set = {}, observe } = {}) {
  const settings = mboSettings(root, { ...set, stopOn: 1 }), runs = [], orders = [];
  const stream = new MboStream({ tick, settings, onEvent: (e) => { if (e.k === 'stoprun') runs.push(e); }, onColumn: null });
  observe?.(stream);
  const eng = stream.engine, st = eng.stops, take = st.order.bind(st), ids = { n: 0, sum: 0 }, mine = new Set(known), seen = {};
  st.order = (g, now) => {
    orders.push({ side: g.side, first: g.first, last: g.last, size: g.size, pts: g.pts, old: g.old, unseen: g.unseen, epoch: eng.counts.resets, now });
    ids.n++; ids.sum += st.ids.ordered;
    if (mine.has(g.agg)) seen[g.agg] = { t: g.first, old: g.old, neverInBook: g.unseen };
    take(g, now);
  };
  for await (const l of lines) { if (!l.length) continue; const b = Buffer.isBuffer(l) ? l : Buffer.from(l); stream.line(b, 0, b.length); }
  eng.reset('end');

  // Each order gets its own result. Orders tied on exchange time share the
  // preceding window and cannot establish a new reference for one another.
  const byTime = [...orders].sort((a, b) => a.first - b.first);
  const starts = new Map(runs.map(r => [r.id, null]));
  const high = [], low = [];
  for (let i = 0; i < byTime.length;) {
    const time = byTime[i].first;
    for (const q of [high, low]) while (q.length && q[0].first < time - LOOK_MS) q.shift();
    let j = i;
    while (j < byTime.length && byTime[j].first === time) {
      const g = byTime[j++], q = g.side > 0 ? high : low;
      g.hi = Math.max(...g.pts);
      g.lo = Math.min(...g.pts);
      g.beyond = !!q.length && (g.side > 0 ? g.hi > q[0].hi : g.lo < q[0].lo);
      if (g.unseen && (g.old || settings.stopCountUnseen)) {
        const key = `U:${g.side}:${time}`;
        if (starts.get(key) === null) starts.set(key, g);
      }
    }
    while (i < j) {
      const g = byTime[i++];
      while (high.length && high.at(-1).hi <= g.hi) high.pop();
      while (low.length && low.at(-1).lo >= g.lo) low.pop();
      high.push(g); low.push(g);
    }
  }

  let seed = 1, shuffled = 0;
  const rand = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  for (let n = 0; n < SHUFFLES; n++) {
    const labels = orders.map(o => (o.old ? 2 : 0) + (o.unseen ? 1 : 0));
    for (let i = labels.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [labels[i], labels[j]] = [labels[j], labels[i]]; }
    const x = new StopRuns(settings, () => { shuffled++; });
    orders.forEach((o, i) => {
      if (i && o.epoch !== orders[i - 1].epoch) x.clear();
      x.clock(o.now);
      x.order({ ...o, old: !!(labels[i] & 2), unseen: !!(labels[i] & 1) }, o.now);
    });
    x.clear();
  }
  const count = (f) => orders.filter(f).length, hours = byTime.length ? (byTime.at(-1).first - byTime[0].first) / 3600e3 : 0;
  return {
    hours: Math.round(hours * 100) / 100, resets: eng.counts.resets, idsInOrder: ids.n ? share(ids.sum, ids.n) : null,
    aggressors: { total: orders.length, old: share(count((o) => o.old), orders.length), neverInBook: share(count((o) => o.unseen), orders.length), oldAndNeverInBook: share(count((o) => o.old && o.unseen), orders.length) },
    runs: { found: runs.length, whenShuffled: shuffled / SHUFFLES },
    newExtreme: { runs: share(runs.filter(r => starts.get(r.id)?.beyond).length, runs.length), allAggressors: share(count(o => o.beyond), orders.length) },
    ...(known.length ? { known: Object.fromEntries(known.map((id) => [id, seen[id] || 'not seen as an aggressor'])) } : {}),
    examples: runs.slice(-20).map((e) => ({ time: new Date(e.t).toISOString(), side: e.side > 0 ? 'buy' : 'sell', from: e.pt * tick, to: e.pt2 * tick, orders: e.orders, size: e.size, share: e.share })),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const files = [], opt = {};
  for (let i = 2; i < process.argv.length; i++) { const a = process.argv[i]; if (a.startsWith('--')) opt[a.slice(2)] = process.argv[++i]; else files.push(a); }
  if (!files.length) { console.error('usage: node bench/mbo-stops.js recording.jsonl[.gz] [--root NQ] [--tick 0.25] [--known id,id] [--set json]'); process.exit(1); }
  async function* read() { for (const f of files) { const s = fs.createReadStream(f); yield* readline.createInterface({ input: f.endsWith('.gz') ? s.pipe(zlib.createGunzip()) : s, crlfDelay: Infinity }); } }
  console.log(JSON.stringify(await measureStops(read(), { root: opt.root || 'NQ', tick: +(opt.tick || 0.25), known: opt.known ? opt.known.split(',') : [], set: opt.set ? JSON.parse(opt.set) : {} }), null, 2));
}
