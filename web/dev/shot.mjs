#!/usr/bin/env node
// Headless Chrome screenshot + console capture over CDP (no dependencies).
//   node web/dev/shot.mjs <url> <out.png> [--w 1400 --h 834 --dpr 2 --wait 4000 --eval "js" --port 9341]
//   --timing            print first-candles / fully-loaded marks and a network waterfall
//   --state file.json   seed localStorage before the page loads ({"gravity.state": {...}, ...}; values are JSON-encoded)
//   --warm              load once, then reload in the same profile (HTTP cache + service worker) and measure the reload
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
const url = args[0], out = args[1];
const W = +opt('w', 1400), H = +opt('h', 834), DPR = +opt('dpr', 2), WAIT = +opt('wait', 4000), PORT = +opt('port', 9341);
const evals = []; args.forEach((a, i) => { if (a === '--eval') evals.push(args[i + 1]); });
const tmp = process.env.SHOT_TMP || '/private/tmp/claude-501/-Users-sandeep/1c5f698e-fafc-4196-a4da-36b57c4e0c44/scratchpad';
const dir = mkdtempSync(join(tmp, 'chrome-'));
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check',
  '--hide-scrollbars', `--window-size=${W},${H}`, '--disable-gpu-vsync', 'about:blank'], { stdio: 'ignore' });
setTimeout(() => { console.error('shot: hard timeout'); console.log(logs.join('\n')); chrome.kill('SIGKILL'); process.exit(2); }, WAIT + 40000).unref();
let ws, id = 0; const pending = new Map(); const logs = []; const net = new Map(); const TIMING = args.includes('--timing'), WARM = args.includes('--warm');
const STATE = opt('state', null);
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function connect() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/json/list`); const l = await r.json(); const p = l.find(x => x.type === 'page'); if (p) return p.webSocketDebuggerUrl; } catch { /* wait */ }
    await sleep(200);
  }
  throw new Error('chrome did not start');
}
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
try {
  ws = new WebSocket(await connect());
  await new Promise(r => ws.addEventListener('open', r));
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); return; }
    if (m.method === 'Runtime.consoleAPICalled') logs.push(`[${m.params.type}] ` + m.params.args.map(a => a.value ?? a.description ?? '').join(' '));
    if (m.method === 'Runtime.exceptionThrown') logs.push('[exception] ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    if (m.method === 'Network.requestWillBeSent') net.set(m.params.requestId, { url: m.params.request.url, t0: m.params.timestamp });
    if (m.method === 'Network.responseReceived') { const r = net.get(m.params.requestId); if (r && m.params.response.fromServiceWorker) r.sw = true; }
    if (m.method === 'Network.loadingFinished') { const r = net.get(m.params.requestId); if (r) { r.t1 = m.params.timestamp; r.bytes = m.params.encodedDataLength; } }
    if (m.method === 'Log.entryAdded') logs.push(`[log ${m.params.entry.level}] ${m.params.entry.text} ${m.params.entry.url || ''}`);
  });
  await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: DPR, mobile: false });
  if (TIMING) {
    await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: false });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__t = {}; const __iv = setInterval(() => { try { const g = window.gravity, c = g && g.active; if (c && c.bars.length && c.ro != null && !window.__t.firstCandles) window.__t.firstCandles = Math.round(performance.now()); if (window.__gt && window.__gt.full && !window.__t.full) { window.__t.full = window.__gt.full; } } catch (e) {} }, 20);` });
  }
  if (STATE) {
    const seed = JSON.parse((await import('node:fs')).readFileSync(STATE, 'utf8'));
    // seed only once per profile so a --warm reload keeps whatever the app saved
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { if (!sessionStorage.getItem('__seeded')) { sessionStorage.setItem('__seeded', '1'); const s = ${JSON.stringify(seed)}; for (const k in s) localStorage.setItem(k, JSON.stringify(s[k])); } } catch (e) {}` });
  }
  if (WARM) {
    await send('Page.navigate', { url });
    await sleep(Math.max(6000, WAIT));
    net.clear(); logs.length = 0;
  }
  await send('Page.navigate', { url });
  await sleep(WAIT);
  for (const e of evals) {
    if (e.startsWith('sleep:')) { await sleep(+e.slice(6)); continue; }
    const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true });
    logs.push('[eval] ' + JSON.stringify(r.result?.value ?? r.exceptionDetails?.exception?.description ?? r.result?.description));
    await sleep(400);
  }
  if (TIMING) {
    const t = await send('Runtime.evaluate', { expression: 'JSON.stringify({ ...window.__t, gt: window.__gt || null })', returnByValue: true });
    logs.push('[timing] ' + t.result.value);
    const rows = [...net.values()].filter(r => r.url.startsWith('http')).sort((a, b) => a.t0 - b.t0);
    const base = rows.length ? rows[0].t0 : 0;
    for (const r of rows) { const u = new URL(r.url); logs.push(`[net] ${((r.t0 - base) * 1000).toFixed(0).padStart(6)} → ${r.t1 ? ((r.t1 - base) * 1000).toFixed(0).padStart(6) : '   ...'} ms ${String(r.bytes || 0).padStart(8)} B ${r.sw ? 'SW ' : '   '}${u.pathname}${u.search.slice(0, 90)}`); }
  }
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(out, Buffer.from(shot.data, 'base64'));
  console.log(logs.join('\n') || '(no console output)');
} catch (e) { console.error('shot failed:', e.message); console.log(logs.join('\n')); }
finally { try { ws && ws.close(); } catch { /* */ } chrome.kill('SIGKILL'); }
