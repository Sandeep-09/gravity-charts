// The browser's half of the sandbox test: things only a real browser can show.
import { Sandbox, ScriptError, POLICY } from '../../src/ui/editor/sandbox.js';

const BARS = Array.from({ length: 50 }, (_, i) => ({ t: i * 60000, o: 1, h: 2, l: 0, c: 1 + i % 3, v: 1, bv: 1, sv: 0 }));
const report = [], hit = [];
document.cookie = 'secret=1'; localStorage.setItem('sandbox-secret', '1');
addEventListener('message', e => { if (e.data !== 0) hit.push('message to the page: ' + JSON.stringify(e.data)); });
const box = new Sandbox(), run = (code, b = box) => b.run({ code: code + '\nplot("a", close)', bars: BARS, inputs: {}, tick: 1 });
const say = (name, ok, detail = '') => report.push({ name, ok, detail: String(detail).slice(0, 300) });
const tryRun = async (name, code, good) => { try { const { result } = await run(code); say(name, good(result.logs), result.logs.join(' | ')); } catch (e) { say(name, e instanceof ScriptError && good([], e), e.message); } };

await tryRun('globals are plain JavaScript only', `const G = Function('return globalThis')(), names = new Set(); for (let o = G; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) for (const k of Reflect.ownKeys(o)) if (o[k] !== undefined) names.add(String(k)); log([...names].filter(k => /fetch|xml|socket|event|message|import|storage|index|cache|navigator|location|timeout|interval|worker|url|blob|crypto|performance|broadcast|channel|rtc|webassembly|shared|console|font|gpu|scheduler|report|origin/i.test(k)))`, l => l[0] === '[]');
await tryRun('no page, storage or network by name', `log(typeof window, typeof document, typeof localStorage, typeof fetch, typeof WebSocket, typeof self, typeof parent)`, l => l[0] === 'undefined undefined undefined undefined undefined undefined undefined');
await tryRun('importScripts and eval give nothing more', `const out = []; for (const c of ['importScripts("http://' + '127.0.0.1:1/x.js")', 'fetch("/api/status")', 'new XMLHttpRequest()', 'postMessage({id:1})', 'new Worker("x")', 'setTimeout(()=>{},0)', 'new BroadcastChannel("a")', 'navigator.sendBeacon("/x")', 'close()()']) try { (0, eval)(c); out.push(c); } catch {} log(out)`, l => l[0] === '[]');
// dynamic import is syntax, so only the content policy stops it; the answer arrives in a later job
await run(`globalThis.got = []; for (const u of [${JSON.stringify(location.origin)} + '/src/util.js', 'data:text/javascript,export default 1']) import(u).then(() => got.push('loaded ' + u), e => got.push('blocked'))`); await new Promise(r => setTimeout(r, 500));
await tryRun('import() is blocked by the content policy', 'log(got.join())', l => l[0] === 'blocked,blocked');
await tryRun('stack traces do not hand out worker objects', `Error.prepareStackTrace = (e, s) => s.map(f => { const x = f.getThis && f.getThis(); const g = f.getFunction && f.getFunction(); return typeof x + typeof g; }); const s = new Error('x').stack; delete Error.prepareStackTrace; log([].concat(s).some(x => /object|function/.test(x)))`, l => l[0] === 'false');

// the same walls without the clean-up in runtime.js: origin and content policy must hold on their own
const raw = src => new Promise(resolve => {
  const f = document.createElement('iframe'); f.setAttribute('sandbox', 'allow-scripts');
  f.srcdoc = `<meta http-equiv="Content-Security-Policy" content="${POLICY}"><script>const w=new Worker(URL.createObjectURL(new Blob([${JSON.stringify(src).replace(/</g, '\\u003c')}])));w.onmessage=e=>parent.postMessage(e.data,'*')</script>`;
  const on = e => { if (e.source === f.contentWindow) { removeEventListener('message', on); hit.pop(); f.remove(); resolve(e.data); } }; addEventListener('message', on); document.body.append(f);
});
const walls = await raw(`(async()=>{const o={};const t=async(n,f)=>{try{o[n]=await f()}catch(e){o[n]='blocked'}};
  await t('fetch',async()=>{await fetch('${location.origin}/api/status');return 'open'});await t('beacon',async()=>{await fetch('${location.origin}/api/status',{mode:'no-cors'});return 'open'});await t('xhr',()=>new Promise((r,j)=>{const x=new XMLHttpRequest();x.onload=()=>r('open');x.onerror=j;x.open('GET','${location.origin}/api/status');x.send()}));
  await t('socket',()=>new Promise((r,j)=>{const s=new WebSocket('${location.origin.replace('http', 'ws')}/ws');s.onopen=()=>r('open');s.onerror=j}));await t('importScripts',()=>{importScripts('${location.origin}/src/util.js');return 'open'});
  await t('indexedDB',()=>new Promise((r,j)=>{const q=indexedDB.open('x');q.onsuccess=()=>r('open');q.onerror=j}));await t('caches',async()=>{await caches.open('x');return 'open'});o.origin=self.origin;postMessage(o)})()`);
say('origin and content policy hold on their own', walls.origin === 'null' && ['fetch', 'beacon', 'xhr', 'socket', 'importScripts', 'indexedDB', 'caches'].every(k => walls[k] === 'blocked'), JSON.stringify(walls));

let ticks = 0; const timer = setInterval(() => ticks++, 50), t0 = performance.now();
await tryRun('an endless loop is stopped while the page stays alive', 'for (;;) {}', (l, e) => /Stopped after 2 seconds/.test(e?.message || '') && ticks > 20); say('stopped in time', performance.now() - t0 < 3500, Math.round(performance.now() - t0) + ' ms, page ticks ' + ticks); clearInterval(timer);
await tryRun('endless recursion is an error', 'const f = () => f() + 1; f()', (l, e) => !!e);
await tryRun('the sandbox works again', 'log(sma(close, 3).length)', l => l[0] === '50');
await tryRun('errors name their line', 'const a = 1;\n\nnope()', (l, e) => e?.line === 3);
box.close(); say('frames are removed', !document.querySelector('iframe')); say('nothing reached the page', !hit.length, hit.join()); say('page data is untouched', localStorage.getItem('sandbox-secret') === '1'); localStorage.removeItem('sandbox-secret');
window.sandboxReport = report; document.getElementById('out').textContent = report.map(r => `${r.ok ? 'pass' : 'FAIL'}  ${r.name}  ${r.detail}`).join('\n');
