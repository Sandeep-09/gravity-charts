// Feeds a definition one candle at a time, the way a live chart does, and checks that nothing already shown changes.
// Every candle is computed twice: while still forming (cut short, clock inside the candle) and once closed.
import assert from "node:assert/strict";
import { resolveInputs } from "../index.js";

export const run = (def, bars, { inputs = {}, symbol = "NQZ6", tick = 0.25, tf = 60, asOf = bars.at(-1)?.t + tf * 1000 } = {}) =>
  def.compute({ bars, inputs: resolveInputs(def, inputs), symbol, tick, chartTf: tf, asOf });

/** A zone or level that is still open may get an end later; what it is and where it starts may not change. */
const start = s => JSON.stringify([s.kind, s.i, s.t, s.price, s.text, s.kind === "rect" ? s.price2 : null, s.kind === "rect" ? null : s.tooltip]);
const isOpen = s => (s.kind === "rect" && s.t2 == null) || !!s.extend;

/**
 * Returns how many marks were seen. `lines: true` also checks plotted values on closed candles.
 * Give `inputs` a mark limit high enough that none is dropped.
 */
export function assertNoRepaint(def, bars, { from = 2, lines = false, ...options } = {}) {
  const tf = options.tf ?? 60, opened = new Map(), ended = new Set(), values = new Map();
  const look = (list, asOf, closed) => {
    const r = run(def, list, { ...options, asOf }), now = r.shapes.map(s => [start(s), s]);
    const starts = new Set(now.map(x => x[0])), full = new Set(r.shapes.map(s => JSON.stringify(s)));
    const newest = list.length - (closed ? 1 : 2);
    const place = s => Math.max(s.i ?? 0, s.i2 ?? 0, s.kind === "rect" ? list.findIndex(b => b.t === s.t) : 0);
    // Lines may lead back to the swings behind a mark, but only together with a new mark on the newest candle.
    const marked = now.some(([key, s]) => s.kind !== "line" && !opened.has(key) && place(s) === newest);
    const at = `${def.id} at candle ${list.length - 1}${closed ? "" : " (forming)"}`;
    for (const key of opened.keys()) assert.ok(starts.has(key), `${at}: lost or changed ${key}`);
    for (const key of ended) assert.ok(full.has(key), `${at}: changed ${key}`);
    for (const [key, s] of now) {
      // New marks belong to the newest closed candle: never to one further back, never to a forming one.
      if (!opened.has(key)) {
        assert.ok(place(s) === newest || (s.kind === "line" && place(s) < newest && marked), `${at}: ${key} is not on the candle that confirmed it`);
        opened.set(key, s);
      }
      if (!isOpen(s)) ended.add(JSON.stringify(s));
    }
    if (lines && closed) for (const p of r.plots) {
      const seen = values.get(p.id) ?? [];
      for (let i = 0; i < seen.length; i++) assert.ok(Object.is(p.values[i], seen[i]), `${at}: ${p.id}[${i}] ${seen[i]} became ${p.values[i]}`);
      values.set(p.id, Array.from(p.values));
    }
  };
  for (let n = from; n <= bars.length; n++) {
    const b = bars[n - 1], list = bars.slice(0, n);
    // Mid-candle price at one extreme, then the other: anything drawn from it would have to be taken back.
    for (const c of [b.h, b.l]) look([...list.slice(0, -1), { ...b, c, h: Math.max(b.o, c), l: Math.min(b.o, c) }], b.t + 1, false);
    look(list, b.t + tf * 1000, true);
  }
  return opened.size;
}

/** Candles from [o, h, l, c, v] rows. */
export const candles = (rows, { start: t0 = Date.UTC(2026, 9, 19, 13, 0), tf = 60 } = {}) =>
  rows.map(([o, h, l, c, v = 1], i) => ({ t: t0 + i * tf * 1000, o, h, l, c, v }));
