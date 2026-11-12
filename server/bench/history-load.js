// Run beside an isolated server, never against production without choosing the URL deliberately.
import WebSocket from 'ws';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
const base = process.argv[2];
const to = process.argv[3];
if (!base || !to) throw new Error('usage: node bench/history-load.js http://127.0.0.1:PORT FIXED_TO_MS');
const ws = new WebSocket(base.replace('http', 'ws') + '/ws');
await once(ws, 'open');
let pingAt = null, samples = [];
ws.on('pong', () => { if (pingAt !== null) { samples.push(performance.now() - pingAt); pingAt = null; } });
const timer = setInterval(() => { if (pingAt === null) { pingAt = performance.now(); ws.ping(); } }, 10);
const queries = [];
try {
  for (let i = 0; i < 12; i++) {
    const queryTo = i < 6 ? +to - i * 60000 : +to;
    const start = performance.now();
    const response = await fetch(`${base}/api/bars?symbol=NQZ6&tf=60&limit=5000&fp=1&to=${queryTo}`);
    const body = await response.text();
    if (!response.ok) throw new Error(body);
    queries.push({ phase: i < 6 ? 'distinct' : 'repeat', ms: +(performance.now() - start).toFixed(2), bytes: Buffer.byteLength(body), hash: createHash('sha256').update(body).digest('hex') });
    await new Promise(r => setTimeout(r, 50));
  }
} finally { clearInterval(timer); ws.close(); }
samples.sort((a,b)=>a-b);
const quantile = p => +(samples[Math.min(samples.length - 1, Math.floor(samples.length * p))] || 0).toFixed(2);
console.log(JSON.stringify({ base, queries, websocketPingMs: { n: samples.length, p50: quantile(.5), p95: quantile(.95), max: quantile(1) } }, null, 2));
