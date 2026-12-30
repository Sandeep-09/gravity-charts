#!/usr/bin/env node
// Demo server for the paper and options panels: made-up prices only, storage in a temporary folder, loopback only.
//   node web/dev/trade-demo-server.mjs [port]   then open /dev/paper-demo.html or /dev/options-demo.html, with ?theme=light
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createOptionsApi, OptionsService } from '../../server/src/options/index.js';
import { STAND_INS } from '../../server/src/options/sources.js';
import { createPaperApi } from '../../server/src/paper/index.js';
import { syntheticChain } from '../../server/test/options-fixture.js';

const web = path.resolve(import.meta.dirname, '..'), port = Number(process.argv[2] || 8899);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gravity-trade-demo-'));
// Four made-up symbols: NQ (volume, no side), FLOW (trades with a side), BARE (no volatility or quotes), OFF (nothing loaded).
const made = { ...STAND_INS.NQ.NDX, name: 'Made-up demo chain' }, sources = { NQ: { NDX: made, QQQ: { ...STAND_INS.NQ.QQQ, name: 'Made-up demo chain' } }, FLOW: { NDX: { ...made, tradeSide: true } }, BARE: { NDX: made }, OFF: STAND_INS.NQ };
const clock = { t: null }, options = new OptionsService({ dataDir: null, sources, tickOf: () => 0.25, priceAt: async () => 25250, now: () => clock.t ?? Date.now(), log: console.log });
for (const root of ['NQ', 'FLOW', 'BARE']) for (const name of Object.keys(sources[root])) {
  const s = options.state(root, name, sources[root][name]), end = Date.now() - 16 * 60000;
  s.days = Array.from({ length: root === 'NQ' ? 45 : 4 }, (_, i) => ({ date: new Date(end - (45 - i) * 86400000).toISOString().slice(0, 10), t: end, spot: 24600 + i * 9 + (i % 5) * 60, iv30: 0.15 + (i % 11) * 0.006, skew: -4 - (i % 4), gex: 1e9 * Math.sin(i / 5) }));
  for (let k = 0; k < 24; k++) {
    clock.t = end - (23 - k) * 300000;
    const chain = syntheticChain({ now: clock.t, volume: 1 + k * 0.12, spot: 25000, ...(root === 'BARE' ? { drop: { iv: null, bid: null, ask: null } } : {}) });
    chain.contracts.forEach((c, i) => { if (c.vol != null) c.vol = Math.round(c.vol * (1 + ((i * 7 + k) % 5) * 0.02 * k)); c.oi = Math.round(c.oi * (1 + 0.4 * Math.sin(k / 6 + i))); });
    if (root === 'FLOW') chain.prints = chain.contracts.filter((_, i) => i % 9 === k % 9).map((c, i) => ({ t: clock.t, key: c.key, qty: 20 + i * 3, px: c.last, side: i % 3 ? 1 : -1 }));
    await options.ingest(s, chain);
  }
}
clock.t = null;
const handlers = [createPaperApi({ dataDir }), createOptionsApi(options)];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.svg': 'image/svg+xml' };
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  for (const handle of handlers) if (await handle(req, res, url)) return;
  const file = path.join(web, path.normalize(decodeURIComponent(url.pathname)));
  if (!file.startsWith(web + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}).listen(port, '127.0.0.1', () => console.log(`trade demo on http://127.0.0.1:${port}/dev/paper-demo.html`));
