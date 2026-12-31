import { isNseSymbol } from '../util.js';
import { tzOffset, DAY } from '../util.js';
import { projectResponse } from './volume-display.js';
import { isNseFutures, nseClose } from './nse-hours.js';

const NY = 'America/New_York';
function fromLocal(local) {
  let utc = local;
  for (let i = 0; i < 3; i++) utc = local - tzOffset(NY, utc);
  return utc;
}

export function sessionProfileRange(ts, meta = {}, rthOnly = false) {
  if (isNseSymbol(meta) || isNseSymbol(meta.root)) {
    const local = ts + 19800000;
    let day = Math.floor(local / DAY) * DAY;
    if (local - day < (9 * 60 + 15) * 60000) day -= DAY;
    const start = day + (9 * 60 + 15) * 60000 - 19800000;
    const end = day + nseClose(new Date(day).toISOString().slice(0, 10), isNseFutures(meta)) * 60000 - 19800000;
    return { start, end, sessionStart: start, sessionEnd: end, mode: 'NSE' };
  }
  const local = ts + tzOffset(NY, ts);
  let date = Math.floor(local / DAY) * DAY;
  if (local - date < 18 * 3600000) date -= DAY;
  const sessionStart = fromLocal(date + 18 * 3600000);
  const sessionEnd = fromLocal(date + DAY + 18 * 3600000);
  if (!rthOnly) return { start: sessionStart, end: sessionEnd, sessionStart, sessionEnd, mode: 'ETH' };
  const clock = (value) => { const [h, m] = value.split(':').map(Number); return (h * 60 + m) * 60000; };
  const open = meta.session?.rthOpen || (meta.root === 'GC' ? '08:20' : '09:30');
  const close = meta.session?.rthClose || (meta.root === 'GC' ? '13:30' : '16:00');
  return { start: fromLocal(date + DAY + clock(open)), end: fromLocal(date + DAY + clock(close)), sessionStart, sessionEnd, mode: 'RTH' };
}

async function requestProfile(args, { signal }) {
  const response = await fetch('/api/profile?' + new URLSearchParams(args), { cache: 'no-store', signal });
  if (!response.ok) throw new Error(`Session profile: HTTP ${response.status}`);
  return projectResponse('profile', await response.json());
}

// Shared by all chart panes: a single authoritative recorded-session snapshot,
// independent of the candles loaded in any particular viewport.
export class SessionProfiles {
  constructor({ fetchProfile = requestProfile, now = Date.now, intervalMs = 2000 } = {}) {
    Object.assign(this, { fetchProfile, now, intervalMs });
    this.entries = new Map(); this.connected = true; this.closed = false;
  }

  subscribe(spec, listener) {
    const key = JSON.stringify([spec.symbol, spec.start, spec.end, spec.mode, spec.va]);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { spec, listeners: new Set(), value: { status: 'loading', rows: null, revision: 0 }, requestedAt: -Infinity, generation: 0 };
      this.entries.set(key, entry);
    }
    entry.listeners.add(listener);
    let released = false;
    const refresh = force => released ? Promise.resolve() : this.refresh(entry, force);
    void refresh();
    return {
      snapshot: () => entry.value, refresh,
      release: () => {
        if (released) return;
        released = true; entry.listeners.delete(listener);
        if (!entry.listeners.size) {
          clearTimeout(entry.timer); clearTimeout(entry.deadline);
          entry.generation++; entry.controller?.abort(); entry.pending = null;
          if (entry.value.status === 'loading') entry.requestedAt = -Infinity;
        }
        for (const [oldKey, old] of this.entries) {
          if (this.entries.size <= 16) break;
          if (!old.listeners.size) this.entries.delete(oldKey);
        }
      },
    };
  }

  notify(entry) {
    for (const listener of entry.listeners) listener(entry.value);
  }

  refresh(entry, force = false) {
    if (this.closed || !this.connected || !entry.listeners.size) return Promise.resolve();
    if (entry.pending) return entry.pending;
    const now = this.now(), { spec } = entry;
    if (!force && entry.complete) return Promise.resolve();
    if (!force && now - entry.requestedAt < this.intervalMs) {
      this.schedule(entry); return Promise.resolve();
    }
    clearTimeout(entry.timer);
    if (now <= spec.start) {
      entry.value = { ...entry.value, status: 'waiting', rows: null };
      this.notify(entry); this.schedule(entry); return Promise.resolve();
    }
    entry.requestedAt = now;
    const generation = ++entry.generation, controller = entry.controller = new AbortController();
    entry.deadline = setTimeout(() => controller.abort(new Error('Session profile timed out')), 15000);
    entry.deadline.unref?.();
    const to = Math.min(now, spec.end) - 1;
    entry.pending = Promise.resolve().then(() => this.fetchProfile({ symbol: spec.symbol, from: spec.start, to, va: spec.va / 100 }, { signal: controller.signal }))
      .then(data => {
        if (generation !== entry.generation || this.closed) return;
        if (!Array.isArray(data.rows) || !Number.isFinite(data.total) || data.total < 0 || data.rows.some(r =>
          !Array.isArray(r) || !Number.isSafeInteger(r[0]) || !Number.isFinite(r[1]) || !Number.isFinite(r[2]) || r[1] < 0 || r[2] < 0)) throw new Error('Invalid session profile data');
        entry.value = { ...data, status: 'ready', revision: entry.value.revision + 1, fetchedAt: this.now(),
          rangeStart: spec.start, rangeEnd: to + 1, developing: now < spec.end, mode: spec.mode };
        entry.complete = now >= spec.end;
        this.notify(entry);
      })
      .catch(error => {
        if (generation !== entry.generation || this.closed) return;
        entry.complete = false;
        entry.value = { ...entry.value, status: entry.value.rows ? 'stale' : 'error', error: error.message || String(error) };
        this.notify(entry);
      })
      .finally(() => {
        if (generation !== entry.generation) return;
        clearTimeout(entry.deadline); entry.pending = null;
        this.schedule(entry);
      });
    return entry.pending;
  }

  schedule(entry) {
    if (this.closed || !this.connected || !entry.listeners.size || entry.complete) return;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => this.refresh(entry), this.intervalMs);
    entry.timer.unref?.();
  }

  setConnected(connected) {
    const was = this.connected; this.connected = connected;
    for (const entry of this.entries.values()) {
      if (!entry.listeners.size) continue;
      if (!connected) {
        clearTimeout(entry.timer); clearTimeout(entry.deadline);
        entry.generation++; entry.controller?.abort(); entry.pending = null;
        entry.value = { ...entry.value, status: entry.value.rows ? 'stale' : 'error', error: 'Feed disconnected' };
        this.notify(entry);
      } else if (!was) void this.refresh(entry, true);
    }
  }

  close() {
    this.closed = true;
    for (const entry of this.entries.values()) {
      clearTimeout(entry.timer); clearTimeout(entry.deadline); entry.generation++; entry.controller?.abort();
    }
    this.entries.clear();
  }
}
