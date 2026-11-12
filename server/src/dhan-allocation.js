// All socket ownership stays in the ingest worker; this module only chooses subscriptions.
export class DepthAllocator {
  constructor({ max = 50, debounceMs = 3000, swapMs = 10000 } = {}) {
    Object.assign(this, { max, debounceMs, swapMs });
    this.pins = []; this.open = []; this.recency = new Map(); this.counter = 0;
    this.focus = null; this.desired = null; this.changedAt = 0; this.lastSwap = -Infinity;
  }
  update({ pins = this.pins, open = this.open, focus = this.desired } = {}, now = Date.now()) {
    this.pins = [...new Set(pins)]; this.open = [...new Set(open)];
    for (const id of this.open) if (!this.recency.has(id)) this.recency.set(id, ++this.counter);
    if (focus !== this.desired) {
      this.desired = focus; this.changedAt = now;
      if (focus) this.recency.set(focus, ++this.counter);
    }
    return this.pool();
  }
  pool() {
    return [...new Set([...this.pins, ...this.open, ...(this.desired ? [this.desired] : [])])]
      .sort((a,b) => (this.recency.get(b)||0)-(this.recency.get(a)||0) || this.pins.indexOf(a)-this.pins.indexOf(b)).slice(0, this.max);
  }
  focused(now = Date.now()) {
    if (!this.desired) { this.focus = null; return null; }
    if (this.desired !== this.focus && now - this.changedAt >= this.debounceMs && now - this.lastSwap >= this.swapMs) {
      this.focus = this.desired; this.lastSwap = now;
    }
    return this.focus;
  }
}
export class HistoryQueue {
  constructor({ rps = 3, now = () => Date.now(), schedule = setTimeout, cancel = clearTimeout, onError = () => {} } = {}) {
    Object.assign(this, { rps, now, schedule, cancel, onError }); this.queue = []; this.keys = new Set(); this.lastStart = -Infinity; this.notBefore = 0;
  }
  add(key, run, priority = 10) {
    if (this.stopped) return;
    if (this.keys.has(key)) { const pending=this.queue.find(item=>item.key===key); if(pending) { pending.priority=Math.min(pending.priority,priority); this.queue.sort((a,b)=>a.priority-b.priority); } return; }
    this.keys.add(key); this.queue.push({ key, run, priority }); this.queue.sort((a,b)=>a.priority-b.priority); this.pump();
  }
  pause(ms) { this.notBefore = Math.max(this.notBefore, this.now() + ms); }
  pump() {
    if (this.stopped || this.busy || this.timer || !this.queue.length) return;
    const delay = Math.max(0, this.lastStart + Math.ceil(1000/this.rps) - this.now(), this.notBefore - this.now());
    this.timer = this.schedule(async () => {
      this.timer = null;
      if (this.stopped) return;
      if (this.now() < this.notBefore) return this.pump();
      const item = this.queue.shift(); this.busy = true; this.lastStart = this.now();
      try { await item.run(); } catch { this.onError('Dhan history request failed'); }
      finally { this.busy = false; this.keys.delete(item.key); this.pump(); }
    }, delay);
  }
  get depth() { return this.queue.length + (this.busy ? 1 : 0); }
  stop() { this.stopped = true; if (this.timer) this.cancel(this.timer); this.queue = []; this.keys.clear(); }
}
