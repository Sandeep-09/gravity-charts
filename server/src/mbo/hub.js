// Main-thread side of the order-by-order engine. It only passes copies and answers along: a crash, a hang or
// an out-of-memory stop of the engine thread ends in "not available right now", never in a market-data fault.
import { Worker } from 'node:worker_threads';

const MAX_UNREAD = 5000;       // copied NSE messages the thread may be behind before new ones are skipped
const MAX_PENDING = 64;

const unavailable = (m) => Object.assign(new Error(m), { status: 503 });

export class MboHub {
  constructor({ enabled = true, heapMb = 384, workerFile = new URL('./worker.js', import.meta.url), onEvents = () => {}, onFlow = () => {}, onView = () => {}, onRestart = () => {}, log = () => {}, timeoutMs = 5000, restartMs = 2000 } = {}) {
    Object.assign(this, { enabled, heapMb, workerFile, onEvents, onFlow, onView, onRestart, log, timeoutMs, restartMs });
    this.worker = null; this.pending = new Map(); this.id = 0;
    this.sent = 0; this.read = 0; this.skipped = new Set(); this.skippedTotal = 0;
    this.syms = []; this.viewList = []; this.restarts = 0; this.fails = 0;
  }

  start() {
    if (!this.enabled || this.closed || this.worker) return;
    let w;
    try { w = new Worker(this.workerFile, { resourceLimits: { maxOldGenerationSizeMb: this.heapMb } }); }
    catch (e) { this.log('[mbo] cannot start', e.message); return this._again(); }
    this.worker = w; this.sent = this.read = 0;
    const at = Date.now();
    w.on('message', (m) => { try { this._message(m); } catch (e) { this.log('[mbo] message', e.message); } });
    w.on('error', (e) => this.log('[mbo] engine stopped:', e.message));
    w.on('exit', (code) => {
      if (this.worker !== w) return;
      this.worker = null;
      for (const p of this.pending.values()) p.reject(unavailable('order-by-order engine restarted; retry request'));
      this.pending.clear();
      if (this.closed) return;
      this.restarts++; this.fails = Date.now() - at > 60000 ? 0 : this.fails + 1;
      this.log(`[mbo] engine exited (${code})`);
      this._again();
    });
    w.postMessage({ type: 'interest', syms: this.syms });
    if (this.viewList.length) w.postMessage({ type: 'views', list: this.viewList });
  }

  _again() {
    this.timer = setTimeout(() => { this.start(); if (this.worker) this.onRestart(); }, Math.min(60000, this.restartMs * 2 ** Math.min(5, this.fails)));
    this.timer.unref();
  }

  _message(m) {
    if (m.type === 'ack') this.read = m.n;
    else if (m.type === 'events') this.onEvents(m.sym, m.events);
    else if (m.type === 'flow') this.onFlow(m.sym, m.flow);
    else if (m.type === 'view') this.onView(m);
    else if (m.type === 'res') { const p = this.pending.get(m.id); if (p) { if (m.error) p.reject(new Error(m.error)); else p.resolve(m.data); } }
  }

  /** Copy one NSE message to the engine. Never waits and never throws. */
  feed(kind, sym, body) {
    if (!this.worker) return;
    try {
      if (this.sent - this.read >= MAX_UNREAD) { this.skipped.add(sym); this.skippedTotal++; return; }
      const at = Date.now();
      if (this.skipped.delete(sym)) { this.sent++; this.worker.postMessage({ type: 'feed', kind: 'gap', sym, at }); }
      this.sent++;
      this.worker.postMessage({ type: 'feed', kind, sym, at, ...body });
    } catch (e) { this.log('[mbo] feed', e.message); }
  }

  interest(syms) {
    this.syms = [...syms];
    try { this.worker?.postMessage({ type: 'interest', syms: this.syms }); } catch { /* restarting */ }
  }

  /** list: [{sym, key, type, args}], the live views somebody is watching. */
  views(list) {
    if (!list.length && !this.viewList.length) return;
    this.viewList = list;
    try { this.worker?.postMessage({ type: 'views', list }); } catch { /* restarting */ }
  }

  query(op, args) {
    if (!this.worker) return Promise.reject(unavailable('order-by-order engine is not running'));
    if (this.pending.size >= MAX_PENDING) return Promise.reject(unavailable('order-by-order engine is busy; retry request'));
    return new Promise((resolve, reject) => {
      const id = ++this.id, done = (fn) => (v) => { clearTimeout(t); this.pending.delete(id); fn(v); };
      const t = setTimeout(done(() => reject(unavailable('order-by-order query timed out'))), this.timeoutMs);
      this.pending.set(id, { resolve: done(resolve), reject: done(reject) });
      this.worker.postMessage({ type: 'query', id, op, args });
    });
  }

  close() {
    this.closed = true; clearTimeout(this.timer);
    try { this.worker?.postMessage({ type: 'shutdown' }); } catch { /* gone */ }
  }
}
