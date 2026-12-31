// The scanner observes existing print batches. It never asks a provider to follow another symbol.
const SEC = 1000, MIN = 60 * SEC, DAY = 1440 * MIN;
const floor = (t, n) => Math.floor(t / n) * n;
const MAX_SYMBOLS = 320, MAX_LEVELS = 512;

// A stack is a run of at least three consecutive diagonal 3:1 imbalances.
export function stackCount(rows) {
  let last, buys = 0, sells = 0, count = 0;
  for (const p of [...rows.keys()].sort((a,b) => a - b)) {
    if (p !== last + 1) buys = sells = 0;
    const [sell, buy] = rows.get(p);
    buys = buy >= 3 * Math.max(1, rows.get(p-1)?.[0] || 0) ? buys + 1 : 0;
    sells = sell >= 3 * Math.max(1, rows.get(p+1)?.[1] || 0) ? sells + 1 : 0;
    if (buys === 3) count++;
    if (sells === 3) count++;
    last = p;
  }
  return count;
}

// Least-squares slope per minute of six cumulative values starting at zero.
export function cvdSlope(deltas) {
  let total = 0, sum = 0;
  for (let i = 0; i < 5; i++) {
    total += deltas[i];
    sum += total * (i + 1 - 2.5);
  }
  return sum / 17.5;
}

export class FlowScanner {
  constructor({ describe, previous, started = Date.now() }) {
    this.describe = describe; this.previous = previous; this.started = started;
    this.states = new Map();
  }

  feed(sym, rows, now = Date.now()) {
    if (!rows.length) return;
    let state = this.states.get(sym);
    if (!state) {
      if (this.states.size >= MAX_SYMBOLS) this.states.delete(this.states.keys().next().value);
      state = { ...this.describe(sym), seconds: Array(301), minutes: Array(6), last: 0 };
      this.states.set(sym, state);
    }
    for (const [t, price, size, side] of rows) {
      if (!(t >= now - 6 * MIN && t <= now + 2 * SEC && Number.isFinite(price) && size > 0 && Number.isFinite(size))) continue;
      state.last = Math.max(t, state.last);
      const s = Math.floor(t / SEC), m = Math.floor(t / MIN);
      let sec = state.seconds[s % 301], min = state.minutes[m % 6];
      if (min?.m > m || sec?.s > s) continue;
      if (sec?.s !== s) state.seconds[s % 301] = sec = {s, delta:0, n:0, big:0};
      if (min?.m !== m) state.minutes[m % 6] = min = {m, volume:0, levels:new Map()};
      sec.n++;
      if (size >= state.bigMin) sec.big++;
      min.volume += size;
      if (side !== 1 && side !== -1) { sec.unknown = min.unknown = true; continue; }
      sec.delta += size * side;
      const p = Math.round(price / state.tick);
      let level = min.levels.get(p);
      if (!level) {
        if (min.levels.size >= MAX_LEVELS) { min.overflow = true; continue; }
        min.levels.set(p, level = [0,0]);
      }
      level[side === 1 ? 1 : 0] += size;
    }
  }

  snapshot(now = Date.now()) {
    const at = floor(now, SEC);
    if (this.cached?.at === at) return this.cached;
    const rows = [], end = floor(at, MIN);
    let queued = false;
    for (const [symbol, state] of this.states) {
      if (at - state.last > 300 * SEC) { this.states.delete(symbol); continue; }
      const deltas = [0,0,0,0,0];
      let big = 0, n = 0, unknown = false;
      for (const sec of state.seconds) {
        if (!sec) continue;
        const age = at / SEC - sec.s;
        if (age <= 0 || age > 300) continue;
        deltas[4 - Math.floor((age - 1) / 60)] += sec.delta;
        big += sec.big;
        if (age <= 10) n += sec.n;
        if (sec.unknown) unknown = true;
      }
      const from = end - 5 * MIN, prior = from - DAY;
      let volume = 0, yesterday = 0, stacks = 0;
      for (let i = 0; i < 5; i++) {
        const m = from / MIN + i, min = state.minutes[m % 6];
        if (min?.m !== m) { volume = stacks = NaN; break; }
        volume += min.volume;
        stacks += min.overflow || min.unknown ? NaN : stackCount(min.levels);
        yesterday += state.past?.get(prior + i * MIN) ?? NaN;
      }
      // At most one low-priority read in flight. Cache one hour, including negative results.
      if (this.previous && !queued && !this.busy && Number.isFinite(volume) && at >= (state.refresh || 0)) {
        queued = this.busy = true;
        state.refresh = end + 55 * MIN;
        this.previous(symbol, prior, prior + 60 * MIN - 1).then(bars => {
          state.past = new Map(bars.map(b => [b.t, b.v]));
        }).catch(() => { state.refresh = end + MIN; }).finally(() => { this.busy = false; });
      }
      const ready = at - this.started >= 5 * MIN, complete = this.started <= from;
      rows.push({symbol, root:state.root, last:state.last, estimated:state.estimated, bigMin:state.bigMin,
        delta:ready && !unknown ? deltas.reduce((a,b)=>a+b,0) : null,
        slope:ready && !unknown ? cvdSlope(deltas) : null,
        stacks:complete && Number.isFinite(stacks) ? stacks : null, big:ready ? big : null,
        ratio:complete && yesterday > 0 && Number.isFinite(volume) ? volume / yesterday : null,
        pace:at - this.started >= 10000 ? n / 10 : null });
    }
    return this.cached = {at, started:this.started, rows};
  }
}
