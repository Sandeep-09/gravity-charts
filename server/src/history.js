// Read-only history queries run apart from HTTP/WebSocket delivery. Only one request is
// dispatched at a time, so the parent can bound and cancel the waiting work.
import { Worker } from 'node:worker_threads';
import { DB_FILE } from './db.js';

const unavailable = (message) => Object.assign(new Error(message), { status: 503 });

export class HistoryReader {
  constructor({ file = DB_FILE(), workerFile = new URL('./history-worker.js', import.meta.url), maxQueue = 16, timeoutMs = 30_000, onError = console.error } = {}) {
    Object.assign(this, { file, workerFile, maxQueue, timeoutMs, onError });
    this.queue = [];
    this.active = null;
    this.id = 0;
    this.closed = false;
    this.heatRing = new Map();
    this.start();
  }

  start() {
    const worker = this.worker = new Worker(this.workerFile, { workerData: { file: this.file } });
    this.ready = false;
    worker.on('message', (m) => {
      if (worker !== this.worker) return;
      if (m.type === 'ready') {
        this.ready = true;
        for (const [sym, cols] of this.heatRing) for (const col of cols.values()) worker.postMessage({ type: 'heat', sym, col });
        this.dispatch();
        return;
      }
      if (m.id !== this.active?.id) return;
      const job = this.active;
      this.active = null;
      clearTimeout(job.timer);
      job.cleanup?.();
      if (m.error) job.reject(new Error(m.error));
      else if (m.body) {
        const body = Buffer.from(m.body.buffer, m.body.byteOffset, m.body.byteLength);
        if (m.etag) body.etag = m.etag;
        job.resolve(body);
      } else job.resolve(m.data);
      this.dispatch();
    });
    worker.on('error', (e) => this.onError('[history] worker error', e));
    worker.on('exit', () => {
      if (worker !== this.worker) return;
      this.worker = null;
      this.ready = false;
      this.fail(unavailable('history worker restarted; retry request'));
      if (!this.closed) this.restartTimer = setTimeout(() => this.start(), 250);
    });
  }

  run(op, args, { priority = false, signal } = {}) {
    if (this.closed) return Promise.reject(unavailable('history reader is closed'));
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (this.queue.length >= this.maxQueue) return Promise.reject(unavailable('history queue is full; retry request'));
    return new Promise((resolve, reject) => {
      const job = { id: ++this.id, op, args, resolve, reject };
      if (signal) {
        const abort = () => {
          reject(signal.reason);
          const index = this.queue.indexOf(job);
          if (index >= 0) this.queue.splice(index, 1);
          job.cleanup();
        };
        signal.addEventListener('abort', abort, { once: true });
        job.cleanup = () => signal.removeEventListener('abort', abort);
      }
      if (priority) this.queue.unshift(job); else this.queue.push(job);
      this.dispatch();
    });
  }

  heat(sym, col) {
    if (this.closed) return;
    let cols = this.heatRing.get(sym);
    if (!cols) this.heatRing.set(sym, (cols = new Map()));
    cols.set(col.t, col);
    if (cols.size > 300) cols.delete(Math.min(...cols.keys()));
    if (this.ready) this.worker.postMessage({ type: 'heat', sym, col });
  }

  dispatch() {
    if (!this.ready || this.active || !this.queue.length) return;
    const job = this.active = this.queue.shift();
    job.timer = setTimeout(() => {
      this.fail(unavailable('history query timed out'));
      this.ready = false;
      this.worker?.terminate();
    }, this.timeoutMs);
    this.worker.postMessage({ id: job.id, op: job.op, args: job.args });
  }

  fail(error) {
    for (const job of [this.active, ...this.queue]) {
      if (!job) continue;
      clearTimeout(job.timer);
      job.cleanup?.();
      job.reject(error);
    }
    this.active = null;
    this.queue = [];
  }

  async close() {
    this.closed = true;
    clearTimeout(this.restartTimer);
    this.fail(unavailable('history reader is closed'));
    await this.worker?.terminate();
  }
}
