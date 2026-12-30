// Cost of the order-by-order tools on top of the engine, on the same lines.
//   node --expose-gc bench/mbo-tools.js [recording.jsonl]
import fs from 'node:fs';
import { MboStream } from '../src/mbo/stream.js';
import { mboSettings } from '../src/mbo/settings.js';
import { queueView } from '../src/mbo/queue.js';
import { depthView, liquidityView } from '../src/mbo/depth.js';
import { alertsView } from '../src/mbo/alerts.js';
import { simulate } from '../test/mbo-support.js';

const file = process.argv[2], tick = +(process.env.TICK || 0.25);
const lines = file ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => Buffer.from(l))
  : simulate({ depth: 1500, perLevel: 5, stepMs: 2, snapshotEvery: 1e9, eat: 8, steps: 60000 }).lines;
const mem = () => { globalThis.gc?.(); const m = process.memoryUsage(); return (m.heapUsed + m.external) / 1048576; }; // external already counts typed arrays

function run(name, set, busy = false) {
  const before = mem(), s = new MboStream({ tick, settings: mboSettings('NQ', set), onEvent: () => {}, onColumn: () => {} }), e = s.engine;
  if (busy) { for (let i = 0; i < 4; i++) for (const type of ['depth', 'liquidity']) e.depth.use(type, { min: i * 2, max: null }, 0); alertsView(e); }
  const t = process.cpuUsage();
  for (const l of lines) s.line(l, 0, l.length);
  const u = process.cpuUsage(t);
  return { s, e, row: { case: name, usPerLine: +((u.user + u.system) / lines.length).toFixed(2), stateMB: +(mem() - before).toFixed(1), orders: e.orders.size } };
}
const each = (fn, n = 200) => { const t = process.cpuUsage(); for (let i = 0; i < n; i++) JSON.stringify(fn()); const u = process.cpuUsage(t); return +((u.user + u.system) / n / 1000).toFixed(3); };

const none = { largeOn: 0, strongOn: 0, stopOn: 0, queueLogMax: 16 };
const CASES = [['engine only', none], ['defaults', {}], ['defaults + stop runs', { stopOn: 1 }], ['all, 4 depth and 4 liquidity filters, alerts', { stopOn: 1 }, true]];
const best = new Map();
run('warm-up', none);
for (let round = 0; round < 5; round++) for (const c of CASES) {     // the least disturbed round counts
  const { row } = run(...c), b = best.get(c[0]);
  best.set(c[0], b ? { ...row, usPerLine: Math.min(b.usPerLine, row.usPerLine), stateMB: Math.max(b.stateMB, row.stateMB) } : row);
}
const { e } = run(...CASES[3]), rows = [...best.values()];
const max = { min: 0, max: null };
console.log(JSON.stringify({ lines: lines.length, marketSeconds: Math.round((e.now - JSON.parse(lines[0]).received_at_ms) / 1000), rows,
  msPerView: { queue: each(() => queueView(e, { levels: 10, orders: 50, pt: null, place: { side: 1, pt: e.touch().b, t: null } })), depth: each(() => depthView(e, { ...max, ticks: 40 })), liquidity: each(() => liquidityView(e, max)), alerts: each(() => alertsView(e)) } }, null, 2));
const n = e.s.depthTicks * 2 + 2, col = 4 * (1 + n * 2);
console.log(`Largest filter history: ${(col * e.s.depthHistoryCols / 1048576).toFixed(1)} MB per depth filter, ${e.s.depthMaxFilters} at most; departures ring ${(e.s.queueLogMax * 40 / 1048576).toFixed(1)} MB.`);
