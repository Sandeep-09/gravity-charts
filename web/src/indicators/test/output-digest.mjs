// One fingerprint per indicator, input set and chart: the numbers and signals on one side, the colours on the
// other. fixtures/output-unchanged.json was recorded before indicator colours moved to theme roles.
import { createHash } from "node:crypto";
import { INDICATORS } from "../index.js";
import { synth } from "./synth.mjs";

const COLOR_KEYS = new Set(["color", "stroke", "background", "textColor", "accent", "colors", "extColors"]);
const sha = (x) => createHash("sha256").update(x).digest("hex").slice(0, 12);
const plain = (k, v) => (ArrayBuffer.isView(v) ? Array.from(v, String) : typeof v === "number" ? String(v) : v);

/** Footprint rows [price in ticks, sell, buy] for bars built by synth(). */
function withFootprint({ bars, trades, tick }) {
  let j = 0;
  for (const [i, b] of bars.entries()) {
    const rows = new Map(), end = bars[i + 1]?.t ?? Infinity;
    for (; j < trades.length && trades[j][0] < end; j++) {
      const [, price, size, side] = trades[j], pt = Math.round(price / tick);
      const row = rows.get(pt) || [pt, 0, 0];
      row[side > 0 ? 2 : 1] += size;
      rows.set(pt, row);
    }
    b.fp = [...rows.values()].sort((a, z) => a[0] - z[0]);
  }
  return { bars, trades, tick };
}

const HOUR = 3600000;
const quote = (oi, delta, gamma) => ({ oi, delta, gamma });
export function charts() {
  // 1-minute CME bars across two session opens, and 5-minute NSE bars from one session's open.
  const cme = withFootprint(synth(2400, { start: Date.UTC(2026, 9, 18, 22, 0) }));
  const nse = withFootprint(synth(75, { start: Date.UTC(2026, 9, 19, 3, 45), tf: 300000, seed: 7, tick: 0.05 }));
  const t = cme.bars[0].t, last = cme.bars.at(-1), pt = Math.round(last.c / cme.tick);
  const points = Array.from({ length: 40 }, (_, k) => [t + (k - 3) * HOUR, 20 + (k % 7), 5 - k, 900 + k * 3]);
  const feed = { status: "ready", series: "VXN", points };
  return {
    cme: {
      ...cme, symbol: "NQZ6", chartTf: 60,
      ext: { volindex: feed, cot: feed, fred: { DGS10: feed } },
      book: [{ ts: last.t + 1000, bids: [[pt - 1, 30], [pt - 2, 45]], asks: [[pt + 1, 20], [pt + 3, 60]] }],
      heat: cme.bars.filter((_, i) => i % 3 === 0).map((b, i) => ({ t: b.t, b: [[pt - 1, 10 + (i % 9)]], a: [[pt + 1, 12 + (i % 5)]] })),
      options: { status: "ready", spot: 100, expiry: "2026-10-29", fetchedAt: t, rows: [
        { strike: 95, ce: quote(10, 0.8, 0.01), pe: quote(40, -0.2, 0.01) }, { strike: 100, ce: quote(30, 0.5, 0.03), pe: quote(25, -0.5, 0.03) },
        { strike: 105, ce: quote(50, 0.2, 0.01), pe: quote(5, -0.8, 0.01) }] },
    },
    nse: { ...nse, symbol: "NIFTY", chartTf: 300, ext: {}, heat: [], book: [], options: { status: "auth-expired" } },
  };
}

/** Settings the synthetic bars need before these draw anything. */
const TUNED = { sdZones: { htfOn: false, showHistory: true }, zigzag: { deviation: 0.05 }, cloudv2: { useHtfTrend: false, requireOfTrigger: false, useMinAtr: false, deadZoneMode: "Off", onlyTightOrHammer: false } };
TUNED.cloudt5 = { ...TUNED.cloudv2, cvdMode: "Off" };

/** Defaults, every switch on, every switch off, then each option of each list. Colours are always the user's own. */
export function inputSets(def) {
  let n = 0;
  const own = () => "#c0de" + (n++).toString(16).padStart(2, "0");
  const colors = {}, on = {}, off = {}, sets = [{}, on, off];
  for (const i of def.inputs) {
    if (i.type === "color") colors[i.name] = own();
    else if (i.type === "color[]") colors[i.name] = i.default.map(own);
    else if (i.type === "boolean") { on[i.name] = true; off[i.name] = false; }
    else if (i.options) for (const o of i.options) if (o !== i.default) sets.push({ [i.name]: o });
  }
  if (TUNED[def.id]) sets.push(TUNED[def.id]);
  return sets.map((s) => ({ ...s, ...colors }));
}

/** [numbers and signals, colours]. The user's colours are kept as they are; the rest only by where each is reused. */
export function digest(id, inputs, chart) {
  const r = INDICATORS[id].compute({ ...chart, inputs });
  const numbers = JSON.stringify(r, (k, v) => (COLOR_KEYS.has(k) ? undefined : k === "status" && v ? v.replace(/fetched [^·]*/, "") : plain(k, v)));
  const seen = new Map(), used = [];
  const name = (c) => {
    if (!c || /^#c0de|^rgba\(192, 222,/.test(c)) return c || null;
    if (!seen.has(c)) seen.set(c, seen.size);
    return seen.get(c);
  };
  for (const part of [...r.plots, ...r.fills, ...r.levels, ...r.shapes, ...(r.rows || [])]) {
    used.push([name(part.color), name(part.stroke), name(part.background), part.colors?.map(name), part.extColors?.map(name)]);
  }
  return [sha(numbers), sha(JSON.stringify(used))];
}
