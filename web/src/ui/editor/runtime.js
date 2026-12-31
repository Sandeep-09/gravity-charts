// What runs inside the sandbox. `runtime` is sent there as text, so it must not use anything from outside itself.
// The outer walls are the frame's opaque origin and its content policy (sandbox.js); in here every worker
// feature is removed as well, so a script sees plain JavaScript and the functions below, nothing else.
export function runtime(scope, port, createBroker) {
  'use strict';
  const now = scope.performance.now.bind(scope.performance), send = port.postMessage.bind(port), Fn = Function, MAX = { plots: 20, marks: 2000, levels: 50, logs: 200, inputs: 24, bars: 20000 };
  const KEEP = new Set(('Object Function Array Number parseFloat parseInt Infinity NaN undefined Boolean String Symbol Date Promise RegExp Error AggregateError EvalError RangeError ReferenceError SyntaxError TypeError URIError '
    + 'JSON Math Intl ArrayBuffer Uint8Array Int8Array Uint16Array Int16Array Uint32Array Int32Array Float32Array Float64Array Uint8ClampedArray BigUint64Array BigInt64Array DataView Map BigInt Set WeakMap WeakSet Proxy Reflect Iterator globalThis '
    + 'decodeURI decodeURIComponent encodeURI encodeURIComponent escape unescape eval isFinite isNaN').split(' '));
  const left = [];
  for (let o = scope; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) for (const k of Reflect.ownKeys(o)) {
    if (typeof k === 'string' && KEEP.has(k)) continue; try { delete o[k]; } catch { /* checked below */ }
    if (Object.prototype.hasOwnProperty.call(o, k)) { try { Object.defineProperty(o, k, { value: undefined, configurable: false, writable: false }); } catch { if (['object', 'function'].includes(typeof o[k]) && o[k]) left.push(String(k)); } } // a fixed number is harmless
  }
  const text = (v, n) => String(v).slice(0, n), num = v => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
  const show = v => { if (typeof v === 'string') return v; try { return JSON.stringify(v, (k, x) => (typeof x === 'number' && !Number.isFinite(x) ? String(x) : typeof x === 'function' ? 'function' : typeof x === 'bigint' ? String(x) : ArrayBuffer.isView(x) ? Array.from(x) : x)) ?? String(v); } catch { return String(v); } };
  // `new Function` puts two lines before the source
  const errorLine = e => { const m = /(?:, <anonymous>|> Function|anonymous@[^:\n]*):(\d+):\d+/.exec(String(e && e.stack || '')); return m && +m[1] > 2 ? +m[1] - 2 : null; };

  function run(job, bars, mark) {
    const strategy = job.kind === 'strategy', all = bars.map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, bv: b.bv, sv: b.sv }));
    const out = { inputs: [], plots: [], marks: [], levels: [], logs: [], dropped: 0 }, updates = [], seen = strategy ? [] : all;
    let handler = null, ended = false;
    // Every series grows with the bars. In an indicator all bars are there at once; in a strategy they arrive one by one.
    const grow = step => { const a = []; const next = i => { a[i] = num(step(i, a)); }; for (let i = 0; i < seen.length; i++) next(i); if (strategy) updates.push(next); return a; };
    const len = (n, name) => { if (!Number.isInteger(n) || n < 1 || n > 5000) throw new RangeError(`${name}: the length must be a whole number from 1 to 5000`); return n; };
    const src = (a, name) => { if (!Array.isArray(a) && !ArrayBuffer.isView(a)) throw new TypeError(`${name}: give a series, such as close`); return a; };
    const back = (name, make) => (a, n) => { src(a, name); len(n, name); return grow(i => { if (i < n - 1) return NaN; for (let k = i - n + 1; k <= i; k++) if (Number.isNaN(num(a[k]))) return NaN; return make(a, i, n); }); };
    const total = (a, i, n) => { let s = 0; for (let k = i - n + 1; k <= i; k++) s += a[k]; return s; };
    const smooth = (name, factor) => (a, n) => { src(a, name); len(n, name); let count = 0, sum = 0, v = NaN; return grow(i => { const x = num(a[i]); if (Number.isNaN(x)) return v; if (count < n) { sum += x; v = ++count === n ? sum / n : NaN; } else v += (x - v) * factor(n); return v; }); };
    const field = f => grow(i => f(seen[i])), at = (v, i) => (typeof v === 'number' ? v : num(v[i])), cross = (a, b, up) => grow(i => { if (!i) return 0; const x = at(a, i - 1) - at(b, i - 1), y = at(a, i) - at(b, i); return up ? +(x <= 0 && y > 0) : +(x >= 0 && y < 0); });
    const open = field(b => b.o), high = field(b => b.h), low = field(b => b.l), close = field(b => b.c), volume = field(b => b.v ?? 0), buyVolume = field(b => b.bv ?? 0), sellVolume = field(b => b.sv ?? 0), time = field(b => b.t);
    const rma = smooth('rma', n => 1 / n), sma = back('sma', (a, i, n) => total(a, i, n) / n);
    const api = {
      bars: seen, open, high, low, close, volume, buyVolume, sellVolume, time, tick: job.tick, symbol: job.symbol, timeframe: job.tf,
      sma, rma, ema: smooth('ema', n => 2 / (n + 1)), sum: back('sum', total), highest: back('highest', (a, i, n) => { let m = -Infinity; for (let k = i - n + 1; k <= i; k++) m = Math.max(m, a[k]); return m; }), lowest: back('lowest', (a, i, n) => { let m = Infinity; for (let k = i - n + 1; k <= i; k++) m = Math.min(m, a[k]); return m; }),
      wma: back('wma', (a, i, n) => { let s = 0; for (let k = 0; k < n; k++) s += a[i - k] * (n - k); return s / (n * (n + 1) / 2); }),
      stdev: back('stdev', (a, i, n) => { const m = total(a, i, n) / n; let s = 0; for (let k = i - n + 1; k <= i; k++) s += (a[k] - m) ** 2; return Math.sqrt(s / n); }),
      change: (a, n = 1) => { src(a, 'change'); len(n, 'change'); return grow(i => (i < n ? NaN : a[i] - a[i - n])); },
      atr: n => rma(grow(i => (i ? Math.max(high[i], close[i - 1]) - Math.min(low[i], close[i - 1]) : high[i] - low[i])), n),
      rsi: (a, n) => { src(a, 'rsi'); const up = rma(grow(i => (i ? Math.max(0, a[i] - a[i - 1]) : NaN)), n), down = rma(grow(i => (i ? Math.max(0, a[i - 1] - a[i]) : NaN)), n); return grow(i => (down[i] === 0 ? (up[i] === 0 ? 50 : 100) : 100 - 100 / (1 + up[i] / down[i]))); },
      crossOver: (a, b) => cross(a, b, true), crossUnder: (a, b) => cross(a, b, false),
      series: fn => { if (typeof fn !== 'function') throw new TypeError('series: give a function of the bar number'); return grow(i => fn(i)); },
      input(name, value, opts = {}) {
        name = text(name, 40); if (out.inputs.length >= MAX.inputs) throw new RangeError(`Up to ${MAX.inputs} inputs`); if (out.inputs.some(x => x.name === name)) throw new Error(`There are two inputs named ${name}`);
        const type = Array.isArray(opts.options) ? 'select' : typeof value; if (!['number', 'boolean', 'select'].includes(type)) throw new TypeError(`Input ${name}: start from a number, true or false, or give options`);
        const d = { name, label: name, type, default: value, ...(type === 'select' ? { options: opts.options.slice(0, 40).map(o => text(o, 60)) } : {}) }; if (type === 'number') for (const k of ['min', 'max', 'step']) if (Number.isFinite(opts[k])) d[k] = opts[k];
        out.inputs.push(d); const given = job.inputs && Object.prototype.hasOwnProperty.call(job.inputs, name) ? job.inputs[name] : value;
        if (type === 'number') return Number.isFinite(+given) ? Math.min(d.max ?? Infinity, Math.max(d.min ?? -Infinity, +given)) : value; if (type === 'boolean') return !!given; return d.options.includes(given) ? given : value;
      },
      plot(title, values, opts = {}) { src(values, 'plot'); if (out.plots.length >= MAX.plots) throw new RangeError(`Up to ${MAX.plots} plots`); out.plots.push({ title: text(title, 60), values, type: opts.type === 'histogram' ? 'histogram' : 'line', color: opts.color == null ? null : text(opts.color, 20), width: num(opts.width) || 1.5 }); },
      mark(i, label, opts = {}) { if (out.marks.length >= MAX.marks) { out.dropped++; return; } out.marks.push({ i: num(i), text: text(label, 40), above: opts.above !== false, color: opts.color == null ? null : text(opts.color, 20) }); },
      level(value, opts = {}) { if (out.levels.length < MAX.levels) out.levels.push({ value: num(value), color: opts.color == null ? null : text(opts.color, 20) }); },
      log(...v) { if (out.logs.length >= MAX.logs) { out.dropped++; return; } out.logs.push(v.map(x => text(show(x), 500)).join(' ').slice(0, 1000)); },
      onBar(fn) { if (!strategy) throw new Error('onBar needs a strategy. Change the kind of this script to Strategy.'); if (typeof fn !== 'function') throw new TypeError('onBar: give a function'); if (handler) throw new Error('Use onBar once'); if (ended) return; handler = fn; },
    };
    const broker = strategy && createBroker ? createBroker(job.broker || {}) : null; if (broker) Object.assign(api, broker.api);
    const console = Object.freeze({ log: api.log, info: api.log, warn: api.log, error: api.log }), names = Object.keys(api);
    const main = Fn(...names, 'console', '$line', '"use strict";' + job.code + '\n'); main(...names.map(k => api[k]), console, mark);
    if (strategy) {
      if (!handler) throw new Error('A strategy needs onBar(i => { … })');
      for (let i = 0; i < all.length; i++) { broker?.bar(all[i], i); seen.push({ ...all[i] }); for (const u of updates) u(i); handler(i); broker?.close(all[i], i); }
    }
    ended = true;
    const plots = out.plots.map(p => { const v = new Float64Array(all.length).fill(NaN); for (let i = 0; i < Math.min(v.length, p.values.length); i++) v[i] = num(p.values[i]); return { ...p, values: v, given: p.values.length }; });
    return { ...out, plots, ...(broker ? { account: broker.result() } : {}) };
  }

  const same = (a, b) => (Number.isNaN(a) && Number.isNaN(b)) || Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  /** First bar before `n` where two runs disagree: { title, i } or null. */
  function differs(a, b, n) {
    for (let k = 0; k < Math.max(a.plots.length, b.plots.length); k++) { const p = a.plots[k], q = b.plots[k]; if (!p || !q) return { title: (p || q).title, i: null }; for (let i = 0; i < Math.min(n, p.values.length, q.values.length); i++) if (!same(p.values[i], q.values[i])) return { title: p.title, i }; }
    const key = r => r.marks.filter(m => m.i < n).map(m => m.i + m.text).sort().join('\n'); if (key(a) !== key(b)) return { title: 'Marks', i: null };
    if (JSON.stringify(a.account?.fills) !== JSON.stringify(b.account?.fills) && n === Infinity) return { title: 'Orders', i: null };
    return null;
  }
  /** Run again on shorter histories: a finished bar must keep its value when later bars arrive. */
  function check(job, budget) {
    const start = now(), full = run(job, job.bars, () => {}), found = []; const again = differs(full, run(job, job.bars, () => {}), Infinity); if (again) found.push({ kind: 'random', ...again });
    const n = job.bars.length, cuts = job.kind === 'strategy' ? [] : [...new Set([n - 1, n - 2, ...[.9, .75, .6, .45, .3, .15].map(f => Math.floor(n * f))])].filter(c => c > 1 && c < n); let done = 0;
    if (!again) for (const c of cuts) { if (now() - start > budget) break; const d = differs(run(job, job.bars.slice(0, c), () => {}), full, c); done++; if (d) { found.push({ kind: 'later', at: c - 1, ...d }); break; } }
    return { found, cuts: done, of: cuts.length };
  }
  function profile(job) {
    const ms = new Map(), hits = new Map(); let line = 0, last = now(); const mark = n => { const t = now(); if (line) ms.set(line, (ms.get(line) || 0) + t - last); hits.set(n, (hits.get(n) || 0) + 1); line = n; last = now(); };
    const t0 = now(); let rounds = 0; do { run({ ...job, code: job.timed }, job.bars, mark); mark(0); line = 0; rounds++; } while (now() - t0 < 300 && rounds < 50);
    return { rounds, lines: [...hits].filter(([n]) => n).map(([n, h]) => ({ line: n, ms: (ms.get(n) || 0) / rounds, hits: h / rounds })).sort((a, b) => a.line - b.line) };
  }
  port.onmessage = e => {
    const job = e.data, t = now(); let answer;
    try { if (!Array.isArray(job.bars) || job.bars.length > MAX.bars) throw new Error('Too many bars'); answer = { ok: true, result: job.task === 'check' ? check(job, job.budget) : job.task === 'profile' ? profile(job) : run(job, job.bars, () => {}) }; }
    catch (err) { answer = { ok: false, error: text(err && err.message || err, 500), line: errorLine(err) }; }
    send({ id: job.id, ms: now() - t, ...answer });
  };
  send({ ready: true, left });
}
