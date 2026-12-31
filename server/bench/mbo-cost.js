// Cost of the order-by-order engine per recorded line, next to the live path's own cost for the same lines.
//   node --expose-gc bench/mbo-cost.js [recording.jsonl]      (a synthetic market when no file is given)
import fs from 'node:fs';
import { StreamProcessor } from '../src/processor.js';
import { MboStream } from '../src/mbo/stream.js';
import { mboSettings } from '../src/mbo/settings.js';
import { simulate } from '../test/mbo-support.js';

function measure(name, lines, tick = 0.25) {
  const bytes = lines.reduce((n, l) => n + l.length, 0), out = { case: name, lines: lines.length, avgLineBytes: Math.round(bytes / lines.length) };
  const run = (fn) => { const t = process.cpuUsage(); for (const l of lines) fn(l); const u = process.cpuUsage(t); return (u.user + u.system) / lines.length; };
  const live = new StreamProcessor({ contract: 'NQZ6', tick, heatRange: 400, onColumn: () => {} });
  let events = 0;
  const mbo = new MboStream({ tick, settings: mboSettings('NQ'), onEvent: () => { events++; }, onColumn: () => {} });
  out.liveUsPerLine = +run((l) => live.line(l, 0, l.length)).toFixed(2); live.drainTrades();
  globalThis.gc?.();
  const before = process.memoryUsage();
  const slow = [];
  out.mboUsPerLine = +run((l) => { const t = performance.now(); mbo.line(l, 0, l.length); slow.push(performance.now() - t); }).toFixed(2);
  slow.sort((a, b) => a - b);
  out.mboP99Us = +(slow[Math.floor(slow.length * 0.99)] * 1000).toFixed(1);
  globalThis.gc?.();
  const after = process.memoryUsage();
  out.stateMB = +((after.heapUsed - before.heapUsed + after.external - before.external) / 1048576).toFixed(1);
  Object.assign(out, { orders: mbo.engine.orders.size, events, resets: mbo.engine.counts.resets });
  return out;
}

const file = process.argv[2], results = [];
if (file) results.push(measure('recording', fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => Buffer.from(l)), +(process.env.TICK || 0.25)));
else {
  const o = { depth: 1500, perLevel: 5, stepMs: 2, snapshotEvery: 1e9, eat: 8 };
  measure('warm-up', simulate({ ...o, steps: 300, keyed: false }).lines);
  results.push(measure('price-keyed, 3000 levels', simulate({ ...o, steps: 20000 }).lines));
  results.push(measure('index-keyed, whole side per line', simulate({ ...o, steps: 600, keyed: false }).lines));
}
console.log(JSON.stringify(results, null, 2));
