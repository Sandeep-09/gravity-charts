#!/usr/bin/env node
// Demo server for the paper and options panels: made-up prices only, storage in a temporary folder, loopback only.
//   node web/dev/trade-demo-server.mjs [port]   then open /dev/paper-demo.html?theme=light
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createPaperApi } from '../../server/src/paper/index.js';

const web = path.resolve(import.meta.dirname, '..'), port = Number(process.argv[2] || 8899);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gravity-trade-demo-'));
const handlers = [createPaperApi({ dataDir })];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.svg': 'image/svg+xml' };
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  for (const handle of handlers) if (await handle(req, res, url)) return;
  const file = path.join(web, path.normalize(decodeURIComponent(url.pathname)));
  if (!file.startsWith(web + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}).listen(port, '127.0.0.1', () => console.log(`trade demo on http://127.0.0.1:${port}/dev/paper-demo.html`));
