// The user's scripts: where they are kept, the templates, and how one becomes an indicator on the chart.
import { loadRegistry, registry, registrySource } from '../../chart/indicators.js';
import { lowerBound, store, symbolMeta, escapeHTML } from '../../util.js';
import { replayable } from '../../data/replay.js';
import { toast } from '../popover.js';
import { Sandbox, cleanResult, plainBars } from './sandbox.js';
import { createBroker } from './broker.js';

const KEY = 'userScripts', MAX_CODE = 100000, MAX_SCRIPTS = 100, MAX_BARS = 20000;
export const KINDS = ['indicator', 'strategy'];
export const newSandbox = () => new Sandbox({ broker: String(createBroker) });

export const TEMPLATES = [
  { name: 'Average line', kind: 'indicator', pane: 'price', code: `// One line on the price: the average close.
const length = input('Length', 20, { min: 1, max: 500, step: 1 });
plot('Average', sma(close, length), { color: 'line1', width: 2 });
` },
  { name: 'Bands', kind: 'indicator', pane: 'price', code: `// A band around the average, as wide as the price usually moves.
const length = input('Length', 20, { min: 2, max: 500, step: 1 });
const width = input('Width', 2, { min: 0.1, max: 10, step: 0.1 });
const middle = ema(close, length);
const spread = stdev(close, length);
plot('Middle', middle, { color: 'muted' });
plot('Upper', series(i => middle[i] + width * spread[i]), { color: 'line2' });
plot('Lower', series(i => middle[i] - width * spread[i]), { color: 'line2' });
` },
  { name: 'Bar delta', kind: 'indicator', pane: 'own', code: `// Buy volume minus sell volume of each bar, and its average.
const length = input('Average', 14, { min: 1, max: 200, step: 1 });
const delta = series(i => buyVolume[i] - sellVolume[i]);
plot('Delta', delta, { type: 'histogram', color: 'line3' });
plot('Average', sma(delta, length), { color: 'text' });
level(0);
` },
  { name: 'Crossing marks', kind: 'indicator', pane: 'price', code: `// Marks the bars where a fast average crosses a slow one.
const fast = ema(close, input('Fast', 9, { min: 1, max: 200, step: 1 }));
const slow = ema(close, input('Slow', 21, { min: 2, max: 500, step: 1 }));
const up = crossOver(fast, slow), down = crossUnder(fast, slow);
plot('Fast', fast, { color: 'line1' });
plot('Slow', slow, { color: 'line2' });
for (let i = 0; i < bars.length; i++) {
  if (up[i]) mark(i, 'Up', { above: false, color: 'up' });
  if (down[i]) mark(i, 'Down', { color: 'down' });
}
` },
  { name: 'Crossing strategy', kind: 'strategy', pane: 'price', code: `// Buys when the fast average crosses above the slow one, sells short on the way down.
// onBar runs after each finished bar. Its orders fill on the next bar.
const fast = ema(close, input('Fast', 9, { min: 1, max: 200, step: 1 }));
const slow = ema(close, input('Slow', 21, { min: 2, max: 500, step: 1 }));
const up = crossOver(fast, slow), down = crossUnder(fast, slow);
plot('Fast', fast, { color: 'line1' });
plot('Slow', slow, { color: 'line2' });
onBar(i => {
  if (up[i] && account.position <= 0) { exit(); buy(); }
  if (down[i] && account.position >= 0) { exit(); sell(); }
});
` },
  { name: 'Breakout strategy', kind: 'strategy', pane: 'price', code: `// Buys above the highest high, with a stop loss and a target measured in average ranges.
const length = input('Length', 20, { min: 2, max: 500, step: 1 });
const risk = input('Stop in ranges', 2, { min: 0.1, max: 20, step: 0.1 });
const reward = input('Target in ranges', 3, { min: 0.1, max: 50, step: 0.1 });
const top = highest(high, length), range = atr(length);
plot('Highest high', top, { color: 'line2' });
onBar(i => {
  if (account.position || !(range[i] > 0)) return;
  const entry = top[i] + tick;
  buy({ stop: entry, stopLoss: entry - risk * range[i], takeProfit: entry + reward * range[i] });
});
` },
  { name: 'Empty script', kind: 'indicator', pane: 'price', code: `// bars, open, high, low, close, volume, buyVolume, sellVolume and time hold one entry a bar.
plot('Close', close);
` },
];

const makeId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const between = (v, d, lo, hi) => (Number.isFinite(+v) && v !== null && v !== '' ? Math.min(hi, Math.max(lo, +v)) : d);
/** Account settings of a strategy test. */
export function cleanTest(t = {}) {
  t = t && typeof t === 'object' ? t : {}; const type = ['fixed', 'percent', 'cash'].includes(t.sizeType) ? t.sizeType : 'fixed';
  return { equity: between(t.equity, 100000, 1, 1e12), sizeType: type, size: between(t.size, type === 'percent' ? 10 : type === 'cash' ? 10000 : 1, 1e-6, 1e12), commission: between(t.commission, 0, 0, 1e6), commissionPct: between(t.commissionPct, 0, 0, 100), slippage: between(t.slippage, 1, 0, 10000), alerts: t.alerts === 1 ? 1 : 0 };
}
/** What the simulator needs to know about the account and the symbol. */
export const brokerOptions = (test, meta, tick) => ({ equity: test.equity, sizing: { type: test.sizeType, value: test.size }, commission: test.commission, commissionPct: test.commissionPct, slippage: test.slippage, tick, pointValue: +meta?.pointValue || 1 });
/** A script as stored, or null. Everything read from a file or from storage passes here. */
export function cleanScript(s) {
  if (!s || typeof s !== 'object' || typeof s.code !== 'string' || s.code.length > MAX_CODE) return null;
  return { id: typeof s.id === 'string' && /^[a-z0-9]{4,24}$/.test(s.id) ? s.id : makeId(), name: (typeof s.name === 'string' && s.name.trim().slice(0, 60)) || 'My script', kind: KINDS.includes(s.kind) ? s.kind : 'indicator', pane: s.pane === 'own' ? 'own' : 'price', code: s.code,
    inputs: cleanResult({ inputs: s.inputs, plots: [], logs: [] }, []).inputs, updated: Number.isFinite(s.updated) ? s.updated : 0, ...(s.kind === 'strategy' ? { test: cleanTest(s.test) } : {}) };
}
export const exportScripts = scripts => JSON.stringify({ kind: 'gravity-scripts', version: 1, scripts }, null, 2);
export function parseScripts(text) {
  let d; try { d = JSON.parse(text); } catch { throw new Error('This is not a script file'); }
  const list = Array.isArray(d) ? d : d?.kind === 'gravity-scripts' ? d.scripts : null; if (!Array.isArray(list)) throw new Error('This is not a script file');
  const scripts = list.slice(0, MAX_SCRIPTS).map(s => cleanScript({ ...s, id: null })).filter(Boolean); if (!scripts.length) throw new Error('There are no scripts in this file'); return scripts;
}

/** A finished run fitted to the bars on the chart now; null when it knows of bars the chart does not show. */
export function fitResult(run, bars) {
  const n = bars.length, last = bars[n - 1]; if (!run || !n || run.lastT > last.t || (run.lastT === last.t && run.lastV > (last.v ?? 0))) return null;
  const at = lowerBound(bars, run.firstT, b => b.t); if (bars[at]?.t !== run.firstT || at + run.count > n || bars[at + run.count - 1].t !== run.lastT) return null;
  if (!at && run.count === n) return run.result; const { result: r } = run;
  return { ...r, plots: r.plots.map(p => { const values = new Float64Array(n).fill(NaN); values.set(p.values, at); return { ...p, values }; }), shapes: r.shapes.map(s => ({ ...s, i: s.i + at })) };
}
const signature = bars => { const b = bars[bars.length - 1]; return [bars.length, bars[0].t, b.t, b.o, b.h, b.l, b.c, b.v].join(); };

function notifyFill({ name, symbol, fill }) {
  const action = fill.qty > 0 ? 'Buy' : 'Sell';
  toast(escapeHTML(`Simulated fill · ${name} · ${symbol} · ${action} ${Math.abs(fill.qty)} at ${fill.price}`), 7500);
}

export class Scripts {
  constructor({ storage = store, sandbox = newSandbox, notify = notifyFill } = {}) { this.notify = notify; this.storage = storage; this.sandbox = sandbox; this.live = new Map(); this.list = this.read(); }
  read() { const v = this.storage.get(KEY, []); return (Array.isArray(v) ? v : []).map(cleanScript).filter(Boolean).slice(0, MAX_SCRIPTS); }
  write() { if (this.storage.set(KEY, this.list) === false) throw new Error('This browser could not store the script. Export it to keep it.'); }
  get(id) { return this.list.find(s => s.id === id); }
  /** Make saved scripts available to charts. Call once the app exists and before its charts are built. */
  start(app) {
    this.app = app; const all = () => { for (const s of this.list) this.register(s); }; if (!this.list.length) return;
    if (registrySource() === 'loading') loadRegistry().then(all); else all();
  }
  create(from) { if (this.list.length >= MAX_SCRIPTS) throw new Error(`Up to ${MAX_SCRIPTS} scripts`); const s = cleanScript({ ...from, id: null, updated: Date.now() }); this.list.push(s); this.write(); this.register(s); return s; }
  save(id, change) {
    const old = this.get(id), s = cleanScript({ ...old, ...change, id, updated: Date.now() }); if (!s) throw new Error('The script is too long'); this.list = this.list.map(x => (x.id === id ? s : x)); this.write(); this.register(s);
    this.refresh(id, true); return s;
  }
  remove(id) { this.list = this.list.filter(s => s.id !== id); this.write(); const key = 'user_' + id; for (const ch of this.app?.charts || []) for (const x of [...ch.inds.list]) if (x.id === key) ch.inds.remove(x.uid); delete registry()[key]; this.live.get(id)?.box.close(); this.live.delete(id); }
  usedBy(id) { return (this.app?.charts || []).filter(ch => ch.inds.list.some(x => x.id === 'user_' + id)); }
  register(s) {
    if (registrySource() === 'loading') return null; const key = 'user_' + s.id, had = this.live.get(s.id), def = had?.def || { id: key, custom: true, compute: ctx => this.compute(s.id, ctx) };
    if (had) { had.runs.clear(); if (had.code !== s.code) had.box.stop(); had.code = s.code; } else this.live.set(s.id, { def, box: this.sandbox(), runs: new Map(), code: s.code });
    Object.assign(def, { title: s.name, group: 'My scripts', description: 'Your own script.', position: s.pane === 'own' ? 'pane' : 'overlay', inputs: s.inputs }); registry()[key] = def; return def;
  }
  /** Called by the chart, which wants an answer at once: give the last run that fits and start a new one if needed. */
  compute(id, ctx) {
    const live = this.live.get(id), s = this.get(id), replay = this.app?.replay;
    const inReplay = replay?.active && replay.ch?.bars === ctx.bars;
    // The chart and the editor must test the same completed candles. Never seed the live alert cursor from replay.
    const end = s.test ? replayable(ctx.bars, ctx.chartTf, ctx.symbol, inReplay ? replay.cutoff : Date.now()) : ctx.bars.length;
    if (!end) return { plots: [], reason: { kind: 'empty', text: 'Waiting for a finished bar' } };
    const bars = ctx.bars.slice(Math.max(0, end - MAX_BARS), end);
    const key = [ctx.symbol, ctx.chartTf, JSON.stringify(ctx.inputs), !!inReplay].join('|');
    let e = live.runs.get(key); if (!e) { live.runs.set(key, e = { next: 0 }); if (live.runs.size > 12) live.runs.delete(live.runs.keys().next().value); }
    const sig = signature(bars), stuck = e.error && (e.stopped || e.errorAt === `${bars.length},${bars[0].t}`);
    if (!e.busy && e.sig !== sig && !stuck) {
      const wait = e.next - Date.now();
      if (wait > 0) { if (!e.timer) e.timer = setTimeout(() => { e.timer = 0; this.refresh(id); }, wait); }
      else {
        e.busy = true; const own = plainBars(bars);
        live.box.run({ code: s.code, kind: s.kind, inputs: ctx.inputs, bars: own, tick: ctx.tick, symbol: ctx.symbol, tf: ctx.chartTf, broker: s.test && brokerOptions(s.test, symbolMeta(ctx.symbol), ctx.tick) }).then(({ result, ms }) => {
          const cleaned = cleanResult(result, own), last = own.at(-1), previous = e.run?.lastT;
          e.run = { result: cleaned.result, count: own.length, firstT: own[0].t, lastT: last.t, lastV: last.v ?? 0 }; e.sig = sig; e.error = null; e.next = Date.now() + Math.max(250, ms * 4);
          // No historical burst on initial load, reconnect, or replay. Only alert on the next completed bar.
          if (s.test?.alerts && previous != null && own.at(-2)?.t === previous && !inReplay && !replay?.active &&
              live.runs.get(key) === e && this.live.get(id) === live && this.usedBy(id).some(ch => ch.bars === ctx.bars)) {
            for (const fill of cleaned.account?.fills || []) if (fill.t === last.t) this.notify({ name: s.name, symbol: ctx.symbol, fill });
          }
        }, err => { e.error = err.message; e.stopped = /^Stopped/.test(err.message); e.errorAt = `${own.length},${own[0].t}`; }).then(() => { e.busy = false; if (live.runs.get(key) === e) this.refresh(id); });
      }
    }
    if (e.error) return { plots: [], reason: { kind: 'error', text: 'Script error', detail: e.error } };
    return fitResult(e.run, ctx.bars) || { plots: [], reason: { kind: 'loading', text: 'Running the script' } };
  }
  refresh(id, layout) { for (const ch of this.usedBy(id)) { ch.inds.recompute(); if (layout) ch.layout(); ch.legend.render(); ch.invalidate(); } }
}
export const userScripts = new Scripts();
