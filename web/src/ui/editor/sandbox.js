// Runs user scripts away from the page. A script lives in a worker, the worker in a hidden frame with
//   - its own opaque origin (sandbox without allow-same-origin): no storage, cookies or access to the page;
//   - a content policy that allows no connection of any kind, so there is no way to send or load anything.
// Nothing in the page compiles script text. When a script runs too long the whole frame is thrown away.
import { runtime } from './runtime.js';
import { cleanAccount, tradeMarks } from './report.js';

export const POLICY = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:; connect-src 'none'; img-src 'none'; form-action 'none'; base-uri 'none'";
export const LIMITS = { run: 2000, check: 6000, profile: 5000, start: 5000 };

/** The worker's whole source. `broker` is the self-contained simulator of a strategy, if there is one. */
export const workerSource = broker => `"use strict";onmessage=e=>{onmessage=null;(${runtime})(globalThis,e.ports[0],${broker || 'null'})};`;
function frameSource(broker) {
  const code = JSON.stringify(workerSource(broker)).replace(/</g, '\\u003c');
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${POLICY}"><script>addEventListener('message',e=>{if(e.source!==parent||!e.ports[0])return;const w=new Worker(URL.createObjectURL(new Blob([${code}],{type:'text/javascript'})));w.postMessage(0,[e.ports[0]])},{once:true})</script>`;
}
function openFrame(broker) {
  const f = document.createElement('iframe'); f.setAttribute('sandbox', 'allow-scripts'); f.setAttribute('aria-hidden', 'true'); f.tabIndex = -1; f.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden'; f.referrerPolicy = 'no-referrer';
  const { port1, port2 } = new MessageChannel(); f.onload = () => f.contentWindow?.postMessage(0, '*', [port2]); f.srcdoc = frameSource(broker); document.body.append(f);
  return { port: port1, close() { port1.close(); f.remove(); } };
}

export class ScriptError extends Error { constructor(message, line = null) { super(message); this.line = line; } }

/** One sandbox: jobs run one after the other. `open` can be replaced in tests. */
export class Sandbox {
  constructor({ broker = null, open = openFrame, limits = LIMITS } = {}) { this.broker = broker; this.open = open; this.limits = limits; this.queue = Promise.resolve(); this.id = 0; }
  run(job) { const next = this.queue.then(() => this.one(job)); this.queue = next.catch(() => {}); return next; }
  async start() {
    if (this.box) return;
    const box = this.box = this.open(this.broker);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { reject(new ScriptError('The script sandbox did not start')); this.stop(); }, this.limits.start);
      box.port.onmessage = e => { clearTimeout(timer); if (e.data?.ready !== true || e.data.left?.length) { reject(new ScriptError('The script sandbox is not closed off in this browser, so scripts stay off' + (e.data?.left?.length ? ': ' + e.data.left.slice(0, 5).map(x => String(x).slice(0, 30)).join(', ') : ''))); this.stop(); } else resolve(); };
      box.cancel = () => { clearTimeout(timer); reject(new ScriptError('Stopped')); };
    });
  }
  async one(job) {
    if (this.closed) throw new ScriptError('Stopped');
    await this.start(); const id = ++this.id, box = this.box, task = job.task || 'run', limit = this.limits[task];
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { reject(new ScriptError(`Stopped after ${limit / 1000} seconds. Look for a loop that does not end.`)); this.stop(); }, limit);
      box.cancel = () => { clearTimeout(timer); reject(new ScriptError('Stopped')); };
      box.port.onmessage = e => {
        const d = e.data; if (!d || d.id !== id) return; clearTimeout(timer); box.cancel = null;
        if (d.ok === true) resolve({ result: d.result, ms: Number(d.ms) || 0 }); else reject(new ScriptError(String(d.error).slice(0, 500), Number.isInteger(d.line) && d.line > 0 ? d.line : null));
      };
      box.port.postMessage({ ...job, task, id, budget: limit / 2 });
    });
  }
  stop() { const b = this.box; this.box = null; b?.cancel?.(); b?.close(); }
  close() { this.closed = true; this.stop(); }
}

const ROLES = new Set(['up', 'down', 'accent', 'text', 'muted', 'warn', 'line1', 'line2', 'line3', 'line4', 'line5', 'line6', 'line7', 'line8']);
const color = (c, fallback) => { const [role, pct] = typeof c === 'string' ? c.split('/') : []; return ROLES.has(role) ? `theme:${role}${/^\d{1,3}$/.test(pct || '') ? '/' + Math.min(100, +pct) : ''}` : fallback; };
const list = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []), num = v => (typeof v === 'number' && Number.isFinite(v) ? v : NaN), words = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
/** What came back is only data from a stranger: keep the known fields, with known types and sizes. */
export function cleanResult(r, bars) {
  const n = bars.length, warn = []; if (!r || typeof r !== 'object') return { inputs: [], logs: [], result: { plots: [] }, warnings: ['The script returned nothing'], account: null };
  const inputs = list(r.inputs, 24).flatMap(d => {
    if (!d || !['number', 'boolean', 'select'].includes(d.type)) return []; const name = words(d.name, 40); if (!name || name.startsWith('__')) return [];
    const base = { name, label: name, type: d.type }; if (d.type === 'boolean') return [{ ...base, default: d.default === true }];
    if (d.type === 'select') { const options = list(d.options, 40).filter(o => typeof o === 'string').map(o => o.slice(0, 60)); return options.length ? [{ ...base, options, default: options.includes(d.default) ? d.default : options[0] }] : []; }
    const o = { ...base, default: num(d.default) || 0 }; for (const k of ['min', 'max', 'step']) if (Number.isFinite(d[k])) o[k] = d[k]; return [o];
  });
  const plots = list(r.plots, 20).filter(p => p && p.values instanceof Float64Array && p.values.length === n).map((p, k) => {
    const title = words(p.title, 60) || `Plot ${k + 1}`, values = Float64Array.from(p.values, v => (Number.isFinite(v) ? v : NaN)), first = values.findIndex(v => !Number.isNaN(v));
    if (first < 0) warn.push(`${title} has no numbers.`); else { let gaps = 0; for (let i = first; i < n; i++) if (Number.isNaN(values[i])) gaps++; if (gaps) warn.push(`${title} has ${gaps} empty ${gaps === 1 ? 'bar' : 'bars'} after it starts.`); }
    if (Number.isFinite(p.given) && p.given !== n && first >= 0) warn.push(`${title} has ${p.given} values for ${n} bars.`);
    return { id: 'p' + k, title, type: p.type === 'histogram' ? 'histogram' : 'line', color: color(p.color, `theme:line${k % 8 + 1}`), width: Math.min(6, Math.max(.5, num(p.width) || 1.5)), values };
  });
  const shapes = list(r.marks, 2000).flatMap(m => { const b = m && Number.isInteger(m.i) ? bars[m.i] : null; return b ? [{ kind: 'label', i: m.i, t: b.t, price: m.above ? b.h : b.l, position: m.above ? 'above' : 'below', text: words(m.text, 40), color: color(m.color, 'theme:text') }] : []; });
  const account = cleanAccount(r.account, bars); if (account) { shapes.push(...tradeMarks(account, bars)); if (!account.fills.length) warn.push('The strategy made no trades on these bars.'); }
  if (!plots.length && !shapes.length && !account) warn.push('Nothing is drawn. Use plot() or mark().');
  const levels = list(r.levels, 50).filter(l => l && Number.isFinite(l.value)).map(l => ({ value: l.value, color: color(l.color, 'theme:muted/45') }));
  return { inputs, logs: list(r.logs, 200).map(l => words(l, 1000)), dropped: Math.max(0, num(r.dropped) || 0), result: { plots, shapes, levels }, warnings: warn, account };
}
export const plainBars = bars => bars.map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, bv: b.bv, sv: b.sv }));
