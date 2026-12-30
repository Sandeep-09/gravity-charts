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
export async function measureStops(lines, { root = 'NQ', tick = 0.25, known = [], set = {} } = {}) {
  const settings = mboSettings(root, { ...set, stopOn: 1 }), runs = [], orders = [];
  const stream = new MboStream({ tick, settings, onEvent: (e) => { if (e.k === 'stoprun') runs.push(e); }, onColumn: null });
  const eng = stream.engine, st = eng.stops, take = st.order.bind(st), ids = { n: 0, sum: 0 }, mine = new Set(known), seen = {};
  st.order = (g, now) => {
    orders.push({ side: g.side, first: g.first, last: g.last, size: g.size, pts: g.pts, old: g.old, unseen: g.unseen, now });
    ids.n++; ids.sum += st.ids.ordered;
    if (mine.has(g.agg)) seen[g.agg] = { t: g.first, old: g.old, neverInBook: g.unseen };
    take(g, now);
  };
  for await (const l of lines) { if (!l.length) continue; const b = Buffer.isBuffer(l) ? l : Buffer.from(l); stream.line(b, 0, b.length); }
  eng.reset('end');

  // High and low of the five minutes before each aggressor order.
  const byTime = [...orders].sort((a, b) => a.first - b.first), beyond = new Map();
  for (let i = 0, h = 0; i < byTime.length; i++) {
    const g = byTime[i];
    while (byTime[h].first < g.first - LOOK_MS) h++;
    let ext = null;
    for (let j = h; j < i; j++) for (const p of byTime[j].pts) if (ext === null || (p - ext) * g.side > 0) ext = p;
    beyond.set(`${g.side}:${g.first}`, ext !== null && g.pts.some((p) => (p - ext) * g.side > 0));
  }
  const extreme = (list) => share(list.filter((x) => beyond.get(`${x.side}:${x.t ?? x.first}`)).length, list.length);

  let seed = 1, shuffled = 0;
  const rand = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  for (let n = 0; n < SHUFFLES; n++) {
    const labels = orders.map((o) => [o.old, o.unseen]);
    for (let i = labels.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [labels[i], labels[j]] = [labels[j], labels[i]]; }
    const x = new StopRuns(settings, () => { shuffled++; });
    orders.forEach((o, i) => { x.clock(o.now); x.order({ ...o, old: labels[i][0], unseen: labels[i][1] }, o.now); });
    x.clear();
  }
  const count = (f) => orders.filter(f).length, hours = byTime.length ? (byTime.at(-1).first - byTime[0].first) / 3600e3 : 0;
  return {
    hours: Math.round(hours * 100) / 100, resets: eng.counts.resets, idsInOrder: ids.n ? share(ids.sum, ids.n) : null,
    aggressors: { total: orders.length, old: share(count((o) => o.old), orders.length), neverInBook: share(count((o) => o.unseen), orders.length), oldAndNeverInBook: share(count((o) => o.old && o.unseen), orders.length) },
    runs: { found: runs.length, whenShuffled: shuffled / SHUFFLES },
    newExtreme: { runs: extreme(runs), allAggressors: extreme(orders) },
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
