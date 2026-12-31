const kinds = ['iceberg', 'sweep', 'order'];
const touches = (e, r) => kinds.includes(e.k) && e.id != null &&
  e.t <= r.to && (e.t2 ?? e.t) >= r.from;
const byTime = (a, b) => a.t - b.t;

export async function loadEvents(range, signal) {
  const query = new URLSearchParams({ ...range, kinds: kinds.join(',') });
  const response = await fetch('/api/mbo/events?' + query, { signal, cache: 'no-store' });
  if (!response.ok) throw Object.assign(new Error('MBO ' + response.status), { status: response.status });
  return response.json();
}

// One client per contract. Supply the full contract code for WebSocket filtering
// when the REST symbol is a root. subscribe returns an unsubscribe function.
export function createMboClient({ symbol, contract = symbol, load = loadEvents, subscribe,
  onChange = () => {}, limit = 2000, retryMs = 500 }) {
  limit = Math.min(20000, Math.max(1, Math.floor(limit) || 2000));
  let range, request, timer, disposed = false, pending;
  let events = new Map();
  const state = { mode: null, tools: {}, loading: false, truncated: false, reason: '' };
  function snapshot() {
    return { ...state, events: [...events.values()].sort(byTime) };
  }
  function notify() { onChange(snapshot()); }

  function trim(map, mark = true) {
    if (map.size <= limit) return false;
    if (mark) state.truncated = true;
    const oldest = [...map.values()].sort(byTime).slice(0, map.size - limit);
    for (const e of oldest) map.delete(e.id);
    return true;
  }

  function cancel() {
    request?.abort();
    clearTimeout(timer);
    pending = null;
    state.loading = false;
  }

  async function reload(delay = retryMs, revisions = { updates: new Map(), removed: new Set(), truncated: false }) {
    cancel();
    if (!range || disposed) return;
    request = new AbortController();
    const { signal } = request;
    pending = revisions;
    state.loading = true;
    state.reason = '';
    notify();
    try {
      const data = await load(range, signal);
      if (signal.aborted) return;
      state.mode = data.mode;
      state.reason = data.reason || '';
      state.truncated = !!data.truncated;
      events = new Map();
      if (data.mode !== 'unavailable') {
        for (const e of data.events) if (touches(e, range)) events.set(e.id, e);
        // Apply tombstones and live revisions that arrived during the load.
        for (const id of pending.removed) events.delete(id);
        for (const [id, e] of pending.updates) events.set(id, e);
        if (pending.truncated) state.truncated = true;
        trim(events);
      }
    } catch (error) {
      if (signal.aborted) return;
      state.reason = error.message;
      if (error.status === 503) {
        state.reason = 'MBO busy, retrying';
        timer = setTimeout(() => reload(Math.min(delay * 2, 15000), revisions), delay);
        notify();
        return;
      }
    }
    pending = null;
    state.loading = false;
    notify();
  }

  function apply(frame) {
    if (disposed || frame.ch !== 'mbo' || frame.symbol !== contract) return;
    if (frame.full || frame.mode === 'unavailable') {
      cancel();
      events.clear();
      Object.assign(state, { mode: frame.mode, tools: frame.tools || {}, truncated: false,
        reason: frame.reason || '' });
      if (!range || frame.mode === 'unavailable') notify();
      else return reload();
      return;
    }
    if (!range || state.mode === 'unavailable') return;
    let changed = false;
    for (const e of frame.events || []) {
      if (!kinds.includes(e.k) || e.id == null) continue;
      if (touches(e, range)) {
        if (pending) {
          pending.removed.delete(e.id);
          pending.updates.set(e.id, e);
        }
        events.set(e.id, e);
        changed = true;
      } else {
        if (pending && (events.has(e.id) || pending.updates.has(e.id) || pending.removed.has(e.id))) {
          pending.updates.delete(e.id);
          pending.removed.add(e.id);
        }
        if (events.delete(e.id)) changed = true;
      }
    }
    if (pending && trim(pending.updates, false)) pending.truncated = true;
    if (changed) { trim(events); notify(); }
  }

  const unsubscribe = subscribe?.(apply);
  return {
    snapshot, apply, reload,
    setRange(from, to) {
      if (disposed || !Number.isFinite(from) || !Number.isFinite(to) || from > to) return;
      if (range?.from === from && range.to === to) return;
      range = { symbol, from, to, limit };
      for (const [id, e] of events) if (!touches(e, range)) events.delete(id);
      if (state.mode !== 'unavailable') return reload();
    },
    close() { disposed = true; cancel(); unsubscribe?.(); events.clear(); },
  };
}

// In-memory adapter for an explicitly supplied fixture, never a product fallback.
export function fakeMboSource(symbol, initial = [], mode = 'exact') {
  const rows = new Map(initial.map(e => [e.id, e]));
  const listeners = new Set();
  return {
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async load(range) {
      const events = [...rows.values()].filter(e => touches(e, range)).sort(byTime);
      return { symbol, mode, events: events.slice(-range.limit), truncated: events.length > range.limit };
    },
    emit(frame) {
      for (const e of frame.events || []) rows.set(e.id, e);
      for (const fn of listeners) fn({ ch: 'mbo', symbol, mode, ...frame });
    },
  };
}
