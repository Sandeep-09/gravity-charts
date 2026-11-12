const KRONOS_TFS = new Set([300, 3600]);
const MIN_BARS = 64;
const MAX_CACHE = 32;

const fail = (status, message) => Object.assign(new Error(message), { status });

// Lazy, cached bridge from the chart server to kronos-forecast on 127.0.0.1:8794.
// One compute per (symbol, timeframe, last closed bar); two panes share the same job.
export class KronosClient {
  constructor({
    history,
    fetchImpl = globalThis.fetch,
    url = process.env.KRONOS_URL || 'http://127.0.0.1:8794',
    timeoutMs = 120000,
  } = {}) {
    if (!history) throw new Error('KronosClient needs a history reader');
    this.history = history;
    this.fetchImpl = fetchImpl;
    this.url = String(url).replace(/\/$/, '');
    this.timeoutMs = timeoutMs;
    this.cache = new Map();
    this.inflight = new Map();
  }

  async forecast({ sym, tf, horizon = 30, lookback = 400 }) {
    if (!KRONOS_TFS.has(tf)) {
      throw fail(400, `unsupported tf ${tf}; Kronos runs on 300 or 3600 only`);
    }

    const buf = await this.history.run('bars', {
      sym, tf, from: null, to: Date.now(), limit: lookback, fp: false,
    });
    const payload = JSON.parse(buf.toString());
    let bars = payload.bars || [];
    // The history worker returns the still-forming bucket as the last bar; a
    // one-tick candle is a bad model input and would also become the cache key.
    if (bars.length && bars[bars.length - 1].t + tf * 1000 > Date.now()) {
      bars = bars.slice(0, -1);
    }
    if (bars.length < MIN_BARS) {
      throw fail(400, `need at least ${MIN_BARS} bars, got ${bars.length}`);
    }

    const lastBarT = bars[bars.length - 1].t;
    const key = `${sym}:${tf}:${lastBarT}:${horizon}`;
    if (this.cache.has(key)) return this.cache.get(key);
    if (this.inflight.has(key)) return this.inflight.get(key);

    const job = this.#compute({ sym, tf, horizon, bars, lastBarT })
      .then((result) => {
        this.#remember(key, result);
        return result;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, job);
    return job;
  }

  async #compute({ sym, tf, horizon, bars, lastBarT }) {
    const body = JSON.stringify({
      bars: bars.map(({ t, o, h, l, c, v }) => ({ t, o, h, l, c, v })),
      horizon,
    });

    let res;
    try {
      res = await this.fetchImpl(`${this.url}/forecast_series`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw fail(503, `kronos service unreachable: ${err.message}`);
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw fail(503, `kronos service returned ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`);
    }

    const data = await res.json();
    return { symbol: sym, tf, generatedAt: Date.now(), lastBarT, ...data };
  }

  #remember(key, result) {
    this.cache.set(key, result);
    while (this.cache.size > MAX_CACHE) {
      this.cache.delete(this.cache.keys().next().value);
    }
  }
}
