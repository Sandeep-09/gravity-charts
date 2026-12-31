const names = { stoprun: 'stopruns', iceberg: 'icebergs', sweep: 'sweeps', order: 'orders' };
const key = k => names[k] || k;
export function available(caps, tool) {
  const mode = caps?.tools?.[key(tool)]?.mode;
  if (caps?.mode === 'unavailable') return false;
  if (key(tool) === 'stopruns') return mode === 'estimate';
  if (['strong', 'depth', 'queue'].includes(tool)) return mode === 'exact';
  return mode === 'exact' || mode === 'estimate';
}

function subscription(caps, options) {
  const mbo = {};
  const kinds = [...new Set(options.kinds || [])].filter(k => available(caps, k)).sort();
  if (kinds.length) mbo.kinds = kinds;
  for (const view of ['depth', 'queue', 'alerts', 'liquidity']) {
    if (!options[view] || !available(caps, view)) continue;
    mbo[view] = view === 'liquidity' && caps.tools.liquidity.mode === 'estimate' ? true : options[view];
  }
  return mbo;
}

function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    function cancel() { clearTimeout(timer); reject(signal.reason); }
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

export function createMboSource({
  fetcher = globalThis.fetch, retryMs = 500, retries = 3,
  socket = () => new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws'),
} = {}) {
  const cache = new Map(), streams = new Map();
  async function request(path, params, signal) {
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v != null) query.set(k, v);
    for (let i = 0; ; i++) {
      signal?.throwIfAborted();
      const r = await fetcher('/api/mbo/' + path + '?' + query, { signal, cache: 'no-store' });
      if (r.ok) return r.json();
      if (r.status !== 503 || i >= retries) throw Object.assign(new Error('MBO ' + r.status), { status: r.status });
      signal?.throwIfAborted();
      await pause(retryMs * 2 ** i, signal);
    }
  }
  function capabilities(symbol) {
    // A symbol with no active stream receives no restart frames.
    if (!cache.has(symbol) || cache.get(symbol).expires <= Date.now()) {
      const pending = request('capabilities', { symbol }).catch(error => {
        if (cache.get(symbol)?.pending === pending) cache.delete(symbol);
        throw error;
      });
      cache.set(symbol, { pending, expires: Date.now() + 30000 });
    }
    return cache.get(symbol).pending;
  }
  async function get(path, params, signal) {
    path = path.replace(/^(?:\/api\/mbo\/|\/)/, '');
    const { symbol } = params;
    signal?.throwIfAborted();
    const caps = await capabilities(symbol);
    if (path === 'capabilities') return caps;
    const tool = path.split('/')[0];
    const unavailable = k => ({ symbol, mode: 'unavailable',
      reason: caps.tools?.[key(k)]?.reason || caps.reason || 'Unavailable for this symbol' });
    if (tool === 'events') {
      const kinds = String(params.kinds || 'iceberg,sweep,order').split(',');
      const allowed = kinds.filter(k => available(caps, k));
      if (!allowed.length) return unavailable(kinds[0]);
      params = { ...params, kinds: allowed.join(',') };
    } else if (tool !== 'settings' && !available(caps, tool)) return unavailable(tool);
    if (tool === 'liquidity' && caps.tools.liquidity.mode === 'estimate' && (params.min > 0 || params.max != null))
      return { symbol, mode: 'unavailable', reason: 'Size filters need individual orders' };
    return request(path, params, signal);
  }

  function watch(symbol, options, onFrame) {
    let stopped = false, stream;
    const listen = frame => { if (!stopped) onFrame(frame); };
    async function start() {
      const caps = await capabilities(symbol);
      if (stopped) return;
      const mbo = subscription(caps, options);
      if (caps.mode === 'unavailable' || (!options.base && !Object.keys(mbo).length)) return listen({ ...caps, ch: 'mbo', full: true });
      const id = JSON.stringify([symbol, mbo], (_, v) => v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
      stream = streams.get(id);
      if (stream) {
        stream.listeners.add(listen);
        if (stream.status) listen(stream.status);
        return;
      }
      const listeners = new Set([listen]);
      stream = { listeners, id };
      streams.set(id, stream);
      function send(frame) {
        if (frame.full || frame.ch === 'error') stream.status = frame;
        for (const fn of listeners) fn(frame);
      }
      async function connect() {
        try {
          const current = await capabilities(symbol);
          if (!listeners.size) return;
          const args = subscription(current, mbo);
          if (current.mode === 'unavailable' || (!options.base && !Object.keys(args).length)) return send({ ...current, ch: 'mbo', full: true });
          // Ordinary events arrive on the base channel. Only optional kinds are legal on the wire.
          if (args.kinds) {
            args.kinds = args.kinds.filter(k => ['large', 'strong', 'stoprun'].includes(k));
            if (!args.kinds.length) delete args.kinds;
          }
          const ws = stream.ws = socket();
          ws.onopen = () => {
            if (listeners.size) ws.send(JSON.stringify({ op: 'subscribe', symbol, channels: ['mbo'], mbo: args }));
          };
          ws.onmessage = ({ data }) => {
            if (!listeners.size || stream.ws !== ws) return;
            let frame;
            try { frame = JSON.parse(data); } catch { return; }
            if (frame.symbol && frame.symbol !== symbol && frame.symbol !== current.symbol) return;
            if (frame.ch !== 'mbo' && frame.ch !== 'error') return;
            if (frame.full && frame.tools) cache.set(symbol, { pending: Promise.resolve(frame), expires: Date.now() + 30000 });
            send(frame);
          };
          ws.onclose = () => {
            if (!listeners.size) return;
            cache.delete(symbol);
            send({ ch: 'error', reason: 'Disconnected, reconnecting' });
            stream.timer = setTimeout(connect, retryMs);
          };
        } catch (error) { send({ ch: 'error', reason: error.message }); }
      }
      connect();
    }
    if (!options.base && !options.kinds?.length && !options.depth && !options.queue && !options.liquidity && !options.alerts) return () => {};
    start().catch(error => listen({ ch: 'error', reason: error.message }));
    return () => {
      if (stopped) return;
      stopped = true;
      if (!stream || !stream.listeners.delete(listen) || stream.listeners.size) return;
      streams.delete(stream.id);
      clearTimeout(stream.timer);
      stream.ws?.close();
    };
  }
  return { capabilities, get, watch };
}

// Explicit fixtures only. Functions can model server-side filtering and changing lists.
export function fakeMboSource(fixtures) {
  const listeners = new Set();
  const source = createMboSource({
    async fetcher(url) {
      const [path, query] = url.slice('/api/mbo/'.length).split('?');
      const params = Object.fromEntries(new URLSearchParams(query));
      const value = fixtures[params.symbol]?.[path];
      if (!value) throw new Error('Missing fixture for ' + path);
      return { ok: true, json: () => typeof value === 'function' ? value(params) : value };
    },
    socket() {
      const ws = { send(data) { ws.sub = JSON.parse(data); }, close() { listeners.delete(ws); } };
      listeners.add(ws);
      queueMicrotask(() => ws.onopen());
      return ws;
    },
  });
  return { ...source, emit(symbol, frame) {
    for (const ws of listeners) {
      if (ws.sub?.symbol !== symbol || (frame.view && !ws.sub.mbo[frame.view])) continue;
      const events = frame.events?.filter(e => e.k === 'reset' || ws.sub.mbo.kinds?.includes(e.k));
      ws.onmessage({ data: JSON.stringify({ ch: 'mbo', symbol, ...frame, events }) });
    }
  } };
}
