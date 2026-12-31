// Market structure studies: sweeps, fair value gaps, session gaps, breakouts, structure shifts, ranges,
// candle and chart patterns, and levels price has not come back to.
//
// Everything here is read from closed candles only and appears on the candle that confirmed it, never earlier.
// A swing high needs `right` lower candles after it, so it is known `right` candles late; tooltips say so.
// Once shown, a mark keeps its place and price. An open zone or level only ever gains an end.
import { sessionProfileRange } from "../data/session-profile.js";
import { symbolMeta } from "../util.js";
import { emptyResult, inp } from "./lib/common.js";
import { anchoredPeriods, barOpens, barStep } from "./lib/coverage.js";
import { fmtPrice } from "./lib/format.js";
import { atr } from "./lib/math.js";
import { keyLevelSeries } from "./parity-trend.js";
import { closedCount } from "./trend-extra.js";

const ATR_LENGTH = 14;
const plural = (n, word = "candle") => `${n} ${word}${n === 1 ? "" : "s"}`;
const colorInput = (colors, labels) => ({ ...inp.colors(colors), labels });
const SIDES = colorInput(["theme:up", "theme:down"], ["Up", "Down"]);
const swingInputs = (left = 5, right = 3) => [
  inp.num("left", "Candles before a swing", left, { min: 1, max: 50, step: 1, group: "Swings" }),
  inp.num("right", "Candles to confirm a swing", right, { min: 1, max: 50, step: 1, group: "Swings" }),
];
const limitInput = (dflt = 40) => inp.num("maxMarks", "Most marks shown", dflt, { min: 1, max: 300, step: 1, group: "Display" });
const swingBars = (i) => i.left + i.right + 1;

// ------------------------------------------------------------------ shared parts

/**
 * Swing highs and lows among the first `end` bars, in the order they were confirmed:
 * [{ high, i, price, at }], where `at` = i + right is the bar that confirmed it.
 * A swing is strictly beyond the `left` bars before it and at least level with the `right` bars after it.
 */
export function swings(bars, left, right, end = bars.length) {
  const out = [];
  for (let i = left; i + right < end; i++) {
    const { h, l } = bars[i];
    let high = true, low = true;
    for (let k = 1; k <= left && (high || low); k++) {
      if (bars[i - k].h >= h) high = false;
      if (bars[i - k].l <= l) low = false;
    }
    for (let k = 1; k <= right && (high || low); k++) {
      if (bars[i + k].h > h) high = false;
      if (bars[i + k].l < l) low = false;
    }
    if (high) out.push({ high: true, i, price: h, at: i + right });
    if (low) out.push({ high: false, i, price: l, at: i + right });
  }
  return out;
}

/** Calls step(i, swings confirmed on bar i) for every closed bar. */
function walk(end, list, step) {
  for (let i = 0, k = 0; i < end; i++) {
    const fresh = [];
    while (k < list.length && list[k].at === i) fresh.push(list[k++]);
    step(i, fresh);
  }
}

/** Keeps `list` ordered so that the level price would reach first is last. `falling`: reached from below. */
function insert(list, item, price, falling) {
  let at = list.length;
  while (at && (falling ? list[at - 1][price] < item[price] : list[at - 1][price] > item[price])) at--;
  list.splice(at, 0, item);
}

const setup = ({ bars, chartTf, asOf }) => {
  const step = barStep(bars, chartTf);
  return { step, end: closedCount(bars, step, asOf) };
};
const arrow = (bars, i, up, color, tooltip) => ({
  kind: up ? "triangle-up" : "triangle-down", i, t: bars[i].t, price: up ? bars[i].l : bars[i].h,
  position: up ? "below" : "above", size: 8, color, tooltip,
});
const label = (bars, i, up, text, color, tooltip) => ({
  kind: "label", i, t: bars[i].t, price: up ? bars[i].l : bars[i].h, position: up ? "below" : "above", size: 10, text, color, tooltip,
});
const segment = (bars, i, price, i2, price2, color, extra = {}) => ({
  kind: "line", i, t: bars[i].t, price, i2, t2: bars[i2].t, price2, color, width: 1, dash: true, ...extra,
});
const zone = (bars, i, to, price, price2, color, extra = {}) => ({
  kind: "rect", t: bars[i].t, ...(to == null ? {} : { t2: bars[to].t }), price, price2, color, ...extra,
});
/** The note beside the name, or the reason nothing is drawn. */
function finish(r, note, nothing) {
  if (r.shapes.length) { if (note) r.status = note; }
  else { r.status = nothing; r.reason = { kind: "empty", text: "None found", detail: nothing }; }
  return r;
}
const swingNote = (right) => `Swings are confirmed ${plural(right)} later`;

// ------------------------------------------------------------------ Liquidity sweeps

/**
 * A closed bar that trades past a confirmed swing and closes back inside it: [{ i, high, price, from, at, count }].
 * A bar closing beyond a swing breaks it; either way that swing is used up. When one bar sweeps several, the
 * furthest is given and `count` says how many.
 */
export function sweepEvents(bars, { left, right }, end = bars.length) {
  const out = [], live = { true: [], false: [] };
  walk(end, swings(bars, left, right, end), (i, fresh) => {
    const b = bars[i];
    for (const high of [true, false]) {
      const list = live[high], past = p => (high ? b.h > p : b.l < p), beyond = p => (high ? b.c > p : b.c < p);
      let hit = null, count = 0;
      while (list.length && past(list.at(-1).price)) {
        const s = list.pop();
        if (beyond(s.price)) continue;
        hit = s; count++;
      }
      if (hit) out.push({ i, high, price: hit.price, from: hit.i, at: hit.at, count });
    }
    for (const s of fresh) insert(live[s.high], s, "price", s.high);
  });
  return out;
}

export const liquiditySweeps = {
  id: "liqsweeps", title: "Liquidity Sweeps", group: "Structure", position: "overlay", needs: ["bars"], titleInputs: ["left", "right"], minBars: swingBars,
  description: "A candle that trades past an earlier swing high or low and closes back inside. The arrow is on the candle that did it, once it has closed; the line leads back to the swing.",
  inputs: [colorInput(["theme:up", "theme:down"], ["Low swept", "High swept"]), ...swingInputs(), limitInput()],
  compute(ctx) {
    const { bars, inputs, tick } = ctx, r = emptyResult(), [up, down = up] = inputs.colors;
    for (const e of sweepEvents(bars, inputs, setup(ctx).end).slice(-inputs.maxMarks)) {
      const color = e.high ? down : up, side = e.high ? "high" : "low";
      const more = e.count > 1 ? `, with ${e.count - 1} more` : "";
      r.shapes.push(segment(bars, e.from, e.price, e.i, e.price, color),
        arrow(bars, e.i, !e.high, color, `Swept the swing ${side} at ${fmtPrice(e.price, tick)}${more}\n${plural(e.i - e.from)} after it, confirmed ${plural(e.at - e.from)} after it`));
    }
    return finish(r, swingNote(inputs.right), "No candle traded past a swing and closed back inside it.");
  },
};

// ------------------------------------------------------------------ Session sweeps

const SESSION_LEVELS = [
  ["pdh", true, "Prior day high", "showDay"], ["pdl", false, "Prior day low", "showDay"],
  ["pwh", true, "Prior week high", "showWeek"], ["pwl", false, "Prior week low", "showWeek"],
  ["onh", true, "Overnight high", "showNight"], ["onl", false, "Overnight low", "showNight"],
];

/** First sweep of each prior-period level inside its own day or week: [{ i, high, price, name, start }]. */
export function sessionSweepEvents(bars, symbol, inputs, { chartTf, end = bars.length } = {}) {
  if (!bars.length) return [];
  const { series, breaks } = keyLevelSeries(bars, symbol, { showPWH: inputs.showWeek, showPWL: inputs.showWeek, showPWC: false, showPMH: false, showPML: false }, { chartTf });
  const step = barStep(bars, chartTf), { opens } = barOpens(bars, step, symbol), meta = symbolMeta(symbol) || { root: symbol };
  const out = [];
  for (const [id, high, name, flag] of SESSION_LEVELS) {
    const values = series[id];
    if (!inputs[flag] || !values) continue;
    const restarts = new Set([0, ...(breaks[id] || [])]);
    let used = false, start = 0, opensAt = 0;
    for (let i = 0; i < end; i++) {
      if (restarts.has(i)) {
        used = false; start = i;
        // The overnight range is only finished when regular trading opens.
        if (flag === "showNight") opensAt = sessionProfileRange(opens[i], meta, true).start;
      }
      const price = values[i], b = bars[i];
      if (used || Number.isNaN(price) || opens[i] < opensAt) continue;
      if (opensAt && bars[start].t < opensAt) start = i;
      if (high ? b.h <= price : b.l >= price) continue;
      used = true; // swept, or closed beyond and no longer a level
      if (high ? b.c <= price : b.c >= price) out.push({ i, high, price, name, start });
    }
  }
  return out.sort((a, b) => a.i - b.i);
}

export const sessionSweeps = {
  id: "sessionsweeps", title: "Session Sweeps", group: "Structure", position: "overlay", needs: ["bars"], titleInputs: [], intervals: { max: 14400 },
  description: "The first time a candle trades past the prior day's, prior week's or overnight high or low and closes back inside. The arrow is on that candle, once closed. A level that price closes beyond is finished for that day or week.",
  inputs: [
    colorInput(["theme:up", "theme:down"], ["Low swept", "High swept"]),
    inp.bool("showDay", "Prior day", true, "Levels"), inp.bool("showWeek", "Prior week", true, "Levels"), inp.bool("showNight", "Overnight", true, "Levels"),
    limitInput(),
  ],
  compute(ctx) {
    const { bars, inputs, symbol, tick, chartTf } = ctx, r = emptyResult(), [up, down = up] = inputs.colors;
    for (const e of sessionSweepEvents(bars, symbol, inputs, { chartTf, end: setup(ctx).end }).slice(-inputs.maxMarks)) {
      const color = e.high ? down : up;
      r.shapes.push(segment(bars, e.start, e.price, e.i, e.price, color),
        label(bars, e.i, !e.high, e.name, color, `${e.name} ${fmtPrice(e.price, tick)} swept: traded past it and closed back inside`));
    }
    return finish(r, "", "No prior level was swept, or the prior day is not fully loaded.");
  },
};

// ------------------------------------------------------------------ Fair value gaps

/**
 * Three candles whose first and third do not overlap: [{ i, up, low, high, filled }]. `i` is the third candle,
 * the one that confirms the gap. `filled` is the bar that traded back through it, or -1.
 * fill: "Any touch", "Middle" or "Full gap".
 */
export function fairValueGaps(bars, { minSize, fill }, end = bars.length) {
  const out = [], range = atr(bars, ATR_LENGTH);
  const open = { true: [], false: [] };
  const depth = fill === "Any touch" ? 0 : fill === "Middle" ? 0.5 : 1;
  for (let i = 0; i < end; i++) {
    const b = bars[i];
    for (const up of [true, false]) {
      const list = open[up];
      while (list.length && (up ? b.l <= list.at(-1).trigger : b.h >= list.at(-1).trigger)) list.pop().filled = i;
    }
    if (i < 2) continue;
    const a = bars[i - 2], up = b.l > a.h;
    if (!up && b.h >= a.l) continue;
    const low = up ? a.h : b.h, high = up ? b.l : a.l;
    if (!(high - low >= minSize * range[i])) continue;
    const gap = { i, up, low, high, filled: -1, trigger: up ? high - depth * (high - low) : low + depth * (high - low) };
    insert(open[up], gap, "trigger", !up);
    out.push(gap);
  }
  return out;
}

export const fairValueGap = {
  id: "fvg", title: "Fair Value Gaps", group: "Structure", position: "overlay", needs: ["bars"], titleInputs: ["fill"], minBars: () => ATR_LENGTH + 1,
  description: "Three candles in a row where the first and third do not overlap. The zone starts at the third candle, once closed, and ends where price came back through it.",
  inputs: [
    colorInput(["theme:up/20", "theme:down/20", "theme:muted/10"], ["Gap up", "Gap down", "Filled"]),
    inp.num("minSize", "Smallest gap (average ranges)", 0.25, { min: 0, max: 10, step: 0.05 }),
    inp.select("fill", "Counts as filled", "Full gap", ["Any touch", "Middle", "Full gap"]),
    inp.bool("showFilled", "Keep filled gaps", true, "Display"), limitInput(60),
  ],
  compute(ctx) {
    const { bars, inputs, tick } = ctx, r = emptyResult(), [up, down = up, done = up] = inputs.colors;
    const gaps = fairValueGaps(bars, inputs, setup(ctx).end).filter(g => inputs.showFilled || g.filled < 0);
    for (const g of gaps.slice(-inputs.maxMarks)) {
      r.shapes.push(zone(bars, g.i, g.filled < 0 ? null : g.filled, g.low, g.high, g.filled >= 0 ? done : g.up ? up : down, {
        tooltip: `Gap ${g.up ? "up" : "down"} ${fmtPrice(g.low, tick)} to ${fmtPrice(g.high, tick)}\n${g.filled < 0 ? "Not filled" : `Filled after ${plural(g.filled - g.i)}`}`,
      }));
    }
    return finish(r, "", "No gap of this size in the loaded candles.");
  },
};

// ------------------------------------------------------------------ Gap fill

/** Opening gaps between one session's last close and the next one's open: [{ i, up, from, to, pct, filled }]. */
export function sessionGaps(bars, { minPct }, { symbol = "", step = barStep(bars), end = bars.length } = {}) {
  const out = [], periods = anchoredPeriods(bars, "session", symbol, step);
  for (let k = 1; k < periods.length; k++) {
    const p = periods[k], from = periods[k - 1].c, to = p.o;
    if (!p.startKnown || p.first >= end || !(from > 0)) continue;
    const pct = (to / from - 1) * 100;
    if (!pct || Math.abs(pct) < minPct) continue;
    let filled = -1;
    for (let i = p.first; i < end && filled < 0; i++) if (pct > 0 ? bars[i].l <= from : bars[i].h >= from) filled = i;
    out.push({ i: p.first, up: pct > 0, from, to, pct, filled });
  }
  return out;
}

export const gapFill = {
  id: "gapfill", title: "Gap Fill", group: "Structure", position: "overlay", needs: ["bars"], titleInputs: ["minPct"],
  description: "The gap between one session's last price and the next one's open. The zone runs until price trades back to the earlier close, where the fill is marked.",
  inputs: [
    colorInput(["theme:up/20", "theme:down/20", "theme:muted"], ["Gap up", "Gap down", "Fill mark"]),
    inp.num("minPct", "Smallest gap %", 0.1, { min: 0, max: 50, step: 0.05 }), limitInput(30),
  ],
  compute(ctx) {
    const { bars, inputs, symbol, tick } = ctx, r = emptyResult(), { step, end } = setup(ctx), [up, down = up, mark = up] = inputs.colors;
    for (const g of sessionGaps(bars, inputs, { symbol, step, end }).slice(-inputs.maxMarks)) {
      const size = `${Math.abs(g.pct).toFixed(2)}%`;
      r.shapes.push(zone(bars, g.i, g.filled < 0 ? null : g.filled, g.from, g.to, g.up ? up : down, {
        text: `Gap ${g.up ? "up" : "down"} ${size}`, tooltip: `Prior close ${fmtPrice(g.from, tick)}, open ${fmtPrice(g.to, tick)}`,
      }));
      if (g.filled >= 0) r.shapes.push(label(bars, g.filled, g.up, "Gap filled", mark,
        g.filled === g.i ? "Filled on the first candle" : `Filled ${plural(g.filled - g.i)} after the open`));
    }
    return finish(r, "", "No opening gap of this size in the loaded candles.");
  },
};

// ------------------------------------------------------------------ Breakout and retest

/**
 * Closes beyond a confirmed swing, and the first later bar that came back to it and closed on the breakout side:
 * [{ kind: "break" | "retest", i, up, price, from, at, broke }]. A close back through the level, or `wait` bars
 * without a retest, ends it. A bar that breaks several swings counts as breaking the furthest.
 */
export function breakoutEvents(bars, { left, right, wait, tolerance }, end = bars.length) {
  const out = [], range = atr(bars, ATR_LENGTH), live = { true: [], false: [] }, pending = { true: null, false: null };
  walk(end, swings(bars, left, right, end), (i, fresh) => {
    const b = bars[i];
    for (const up of [true, false]) {
      const p = pending[up];
      if (p) {
        const near = tolerance * (range[i] || 0);
        if ((up ? b.c < p.price : b.c > p.price) || i - p.i > wait) pending[up] = null;
        else if (up ? b.l <= p.price + near : b.h >= p.price - near) {
          out.push({ ...p, kind: "retest", i, broke: p.i });
          pending[up] = null;
        }
      }
      const list = live[up];
      let hit = null;
      while (list.length && (up ? b.c > list.at(-1).price : b.c < list.at(-1).price)) hit = list.pop();
      if (hit) {
        const e = { kind: "break", i, up, price: hit.price, from: hit.i, at: hit.at, broke: i };
        out.push(e);
        pending[up] = e;
      }
    }
    for (const s of fresh) insert(live[s.high], s, "price", s.high);
  });
  return out;
}

export const breakoutRetest = {
  id: "breakretest", title: "Breakout and Retest", group: "Structure", position: "overlay", needs: ["bars"], titleInputs: ["left", "right"], minBars: swingBars,
  description: "An arrow where a candle closed beyond an earlier swing, and a Retest mark where price then came back to that level and closed on the breakout side. Both are on the candle that confirmed them.",
  inputs: [
    SIDES, ...swingInputs(8, 4),
    inp.num("wait", "Longest wait for a retest (candles)", 30, { min: 1, max: 500, step: 1, group: "Retest" }),
    inp.num("tolerance", "How near counts (average ranges)", 0.1, { min: 0, max: 5, step: 0.05, group: "Retest" }),
    inp.bool("onlyRetests", "Only breakouts that were retested", false, "Display"), limitInput(),
  ],
  compute(ctx) {
    const { bars, inputs, tick } = ctx, r = emptyResult(), [up, down = up] = inputs.colors;
    let events = breakoutEvents(bars, inputs, setup(ctx).end);
    if (inputs.onlyRetests) events = events.filter(e => e.kind === "retest");
    for (const e of events.slice(-inputs.maxMarks)) {
      const color = e.up ? up : down, side = e.up ? "high" : "low", price = fmtPrice(e.price, tick);
      if (e.kind === "break") r.shapes.push(segment(bars, e.from, e.price, e.i, e.price, color),
        arrow(bars, e.i, e.up, color, `Closed ${e.up ? "above" : "below"} the swing ${side} at ${price}\n${plural(e.i - e.from)} after it, confirmed ${plural(e.at - e.from)} after it`));
      else r.shapes.push(segment(bars, e.broke, e.price, e.i, e.price, color, { dash: false }),
        label(bars, e.i, e.up, "Retest", color, `Came back to ${price} ${plural(e.i - e.broke)} after the breakout and closed ${e.up ? "above" : "below"} it`));
    }
    return finish(r, swingNote(inputs.right), "No candle closed beyond a confirmed swing.");
  },
};

// ------------------------------------------------------------------ Structure shift

/**
 * Closes beyond the latest confirmed swing: [{ i, up, price, from, at, shift }]. `shift` is true when the
 * break goes against the direction of the break before it. Each swing can be broken once.
 */
export function structureEvents(bars, { left, right }, end = bars.length) {
  const out = [];
  let top = null, bottom = null, dir = 0;
  walk(end, swings(bars, left, right, end), (i, fresh) => {
    for (const s of fresh) if (s.high) top = s; else bottom = s;
    const c = bars[i].c, up = !!top && c > top.price, s = up ? top : bottom && c < bottom.price ? bottom : null;
    if (!s) return;
    const now = up ? 1 : -1;
    out.push({ i, up, price: s.price, from: s.i, at: s.at, shift: dir === -now });
    dir = now;
    if (up) top = null; else bottom = null;
  });
  return out;
}

export const structureShift = {
  id: "structureshift", title: "Structure Shift", group: "Structure", position: "overlay", needs: ["bars"], titleInputs: ["left", "right"], minBars: swingBars,
  description: "A close beyond the latest swing. Break: in the same direction as the one before. Shift: against it, the first sign that direction changed. Marked on the candle that closed beyond the level.",
  inputs: [
    SIDES, ...swingInputs(),
    inp.bool("showBreaks", "Show breaks as well as shifts", true, "Display"), inp.bool("showSwings", "Mark swings when confirmed", false, "Display"), limitInput(),
  ],
  compute(ctx) {
    const { bars, inputs, tick } = ctx, r = emptyResult(), { end } = setup(ctx), [up, down = up] = inputs.colors;
    for (const e of structureEvents(bars, inputs, end).filter(x => x.shift || inputs.showBreaks).slice(-inputs.maxMarks)) {
      const color = e.up ? up : down;
      r.shapes.push(segment(bars, e.from, e.price, e.i, e.price, color, { dash: !e.shift }),
        label(bars, e.i, e.up, e.shift ? "Shift" : "Break", color,
          `Closed ${e.up ? "above the swing high" : "below the swing low"} at ${fmtPrice(e.price, tick)}\n${plural(e.i - e.from)} after it, confirmed ${plural(e.at - e.from)} after it`));
    }
    if (inputs.showSwings) for (const s of swings(bars, inputs.left, inputs.right, end).slice(-inputs.maxMarks)) {
      r.shapes.push({ kind: "circle", i: s.at, t: bars[s.at].t, price: s.price, size: 5, color: s.high ? down : up,
        tooltip: `Swing ${s.high ? "high" : "low"} ${fmtPrice(s.price, tick)}, ${plural(inputs.right)} earlier` });
    }
    return finish(r, swingNote(inputs.right), "No candle closed beyond a confirmed swing.");
  },
};

// ------------------------------------------------------------------ Ranges

/**
 * Quiet stretches: [{ i, low, high, broke, up }]. Bar `i` is the first at which the last `length` bars all fit
 * within `width` average ranges. The bounds are fixed there; the range ends at the first close outside them.
 */
export function ranges(bars, { length, width }, end = bars.length) {
  const out = [], range = atr(bars, ATR_LENGTH);
  let cur = null, from = 0;
  for (let i = 0; i < end; i++) {
    if (cur) {
      if (bars[i].c > cur.high || bars[i].c < cur.low) { cur.broke = i; cur.up = bars[i].c > cur.high; cur = null; from = i; }
      continue;
    }
    if (i - from + 1 < length) continue;
    let high = -Infinity, low = Infinity;
    for (let k = i - length + 1; k <= i; k++) { high = Math.max(high, bars[k].h); low = Math.min(low, bars[k].l); }
    if (high - low <= width * range[i]) out.push(cur = { i, low, high, broke: -1, up: false });
  }
  return out;
}

export const rangeBoxes = {
  id: "ranges", title: "Ranges", group: "Structure", position: "overlay", needs: ["bars"], titleInputs: ["length", "width"], minBars: i => Math.max(i.length, ATR_LENGTH),
  description: "Stretches where price stayed in a narrow band. The box starts on the candle that completed the stretch, keeps its high and low, and ends at the first close outside.",
  inputs: [
    colorInput(["theme:line1/12", "theme:up", "theme:down"], ["Range", "Broke up", "Broke down"]),
    inp.num("length", "Candles in the range", 20, { min: 3, max: 200, step: 1 }),
    inp.num("width", "Widest range (average ranges)", 3.5, { min: 0.5, max: 50, step: 0.1 }),
    limitInput(30),
  ],
  compute(ctx) {
    const { bars, inputs, tick } = ctx, r = emptyResult(), [box, up = box, down = box] = inputs.colors;
    for (const g of ranges(bars, inputs, setup(ctx).end).slice(-inputs.maxMarks)) {
      r.shapes.push(zone(bars, g.i, g.broke < 0 ? null : g.broke, g.low, g.high, box, { tooltip: `Range ${fmtPrice(g.low, tick)} to ${fmtPrice(g.high, tick)}\nConfirmed after ${plural(inputs.length)}` }));
      if (g.broke >= 0) r.shapes.push(arrow(bars, g.broke, g.up, g.up ? up : down, `Closed ${g.up ? "above" : "below"} the range after ${plural(g.broke - g.i)}`));
    }
    return finish(r, `Confirmed after ${plural(inputs.length)}`, "No stretch this narrow in the loaded candles.");
  },
};

// ------------------------------------------------------------------ Candle patterns

const CANDLES = [
  ["engulf", "Engulfing", 2], ["pin", "Hammer and shooting star", 1], ["star", "Morning and evening star", 3],
  ["three", "Three soldiers and crows", 3], ["inside", "Inside candle", 2], ["doji", "Doji", 1],
];

/** The pattern of `kind` that bar i completes: { name, side: 1 up, -1 down, 0 neither }, or null. */
export function candlePattern(kind, bars, i, range) {
  const b = bars[i], a = bars[i - 1], z = bars[i - 2];
  const body = x => Math.abs(x.c - x.o), side = x => Math.sign(x.c - x.o), tall = b.h - b.l;
  if (kind === "doji") return tall >= 0.5 * range && tall > 0 && body(b) <= 0.1 * tall ? { name: "Doji", side: 0 } : null;
  if (!a) return null;
  if (kind === "inside") return b.h < a.h && b.l > a.l ? { name: "Inside", side: 0 } : null;
  if (kind === "engulf") {
    const s = side(b);
    if (!s || side(a) !== -s || body(b) <= body(a) || body(b) < 0.5 * range) return null;
    return Math.max(b.o, b.c) >= Math.max(a.o, a.c) && Math.min(b.o, b.c) <= Math.min(a.o, a.c) ? { name: "Engulfing", side: s } : null;
  }
  if (kind === "pin") {
    if (!(tall >= range) || body(b) > tall / 3) return null;
    const above = b.h - Math.max(b.o, b.c), below = Math.min(b.o, b.c) - b.l, five = bars[i - 5];
    // Only against the last five candles: a hammer after a fall, a shooting star after a rise.
    if (!five) return null;
    if (below >= 0.6 * tall && b.l < five.l && a.c < five.c) return { name: "Hammer", side: 1 };
    if (above >= 0.6 * tall && b.h > five.h && a.c > five.c) return { name: "Shooting star", side: -1 };
    return null;
  }
  if (!z) return null;
  const s = side(b);
  if (kind === "star") {
    if (!s || side(z) !== -s || body(z) < 0.6 * range || body(a) > 0.3 * body(z)) return null;
    const middle = (z.o + z.c) / 2;
    return s > 0 ? (b.c > middle && Math.max(a.o, a.c) < middle ? { name: "Morning star", side: 1 } : null)
      : b.c < middle && Math.min(a.o, a.c) > middle ? { name: "Evening star", side: -1 } : null;
  }
  // Three full candles one way, each closing further and opening inside the one before.
  if (!s || [z, a, b].some(x => side(x) !== s || body(x) < 0.5 * (x.h - x.l) || body(x) < 0.4 * range)) return null;
  const steps = (p, q) => (s > 0 ? q.c > p.c && q.o >= p.o && q.o <= p.c : q.c < p.c && q.o <= p.o && q.o >= p.c);
  return steps(z, a) && steps(a, b) ? { name: s > 0 ? "Three soldiers" : "Three crows", side: s } : null;
}

export const candlePatterns = {
  id: "candlepatterns", title: "Candle Patterns", group: "Structure", position: "overlay", needs: ["bars"], titleInputs: [], minBars: () => ATR_LENGTH + 1,
  description: "Names common one, two and three-candle shapes on the candle that completed them, once it has closed. A shape describes the candles; it does not predict the next one.",
  inputs: [
    colorInput(["theme:up", "theme:down", "theme:muted"], ["Up", "Down", "Neither"]),
    ...CANDLES.map(([id, name], k) => inp.bool(id, name, k < 4, "Patterns")), limitInput(60),
  ],
  compute(ctx) {
    const { bars, inputs } = ctx, r = emptyResult(), { end } = setup(ctx), range = atr(bars, ATR_LENGTH), [up, down = up, none = up] = inputs.colors;
    const kinds = CANDLES.filter(([id]) => inputs[id]), found = [];
    for (let i = end - 1; i > 0 && found.length < inputs.maxMarks; i--) {
      if (Number.isNaN(range[i - 1])) break;
      // Size is judged against the candles before this one. One name per candle, the first in the list.
      for (const [id, , count] of kinds) {
        const p = candlePattern(id, bars, i, range[i - 1]);
        if (p) { found.push({ ...p, i, count }); break; }
      }
    }
    for (const p of found.reverse()) r.shapes.push(label(bars, p.i, p.side > 0, p.name, p.side > 0 ? up : p.side < 0 ? down : none, `${p.name}: complete after ${plural(p.count)}`));
    return finish(r, "", "None of the chosen patterns in the loaded candles.");
  },
};

// ------------------------------------------------------------------ Chart patterns

const lineAt = (a, b, i) => a.price + ((b.price - a.price) * (i - a.i)) / (b.i - a.i);

/** What the newest swings (oldest first, high and low in turn) could become, given the average range now. */
function shapesOf(s, tolerance, minHeight, range) {
  const out = [], [p5, p4, p3, p2, p1] = [5, 4, 3, 2, 1].map(k => s.at(-k));
  if (!p3) return out;
  const sign = p1.high ? 1 : -1, same = (a, b, k = 1) => Math.abs(a.price - b.price) <= k * tolerance * range;
  const outer = (a, b) => (sign > 0 ? Math.max : Math.min)(a.price, b.price), inner = (a, b) => (sign > 0 ? Math.min : Math.max)(a.price, b.price);
  if (p5) {
    const shoulder = outer(p5, p1), neck = (p4.price + p2.price) / 2;
    if (sign * (p3.price - shoulder) >= tolerance * range && same(p5, p1, 2) && sign * (shoulder - neck) >= minHeight * range / 2) {
      out.push({ name: sign > 0 ? "Head and shoulders" : "Inverse head and shoulders", points: [p5, p4, p3, p2, p1], neck: [p4, p2], up: sign < 0, limit: p3.price });
    }
  }
  if (!out.length && same(p3, p1) && sign * (inner(p3, p1) - p2.price) >= minHeight * range) {
    out.push({ name: sign > 0 ? "Double top" : "Double bottom", points: [p3, p2, p1], neck: [p2, p2], up: sign < 0, limit: outer(p3, p1) });
  }
  if (p4) {
    const [top1, top2, low1, low2] = p1.high ? [p3, p1, p4, p2] : [p4, p2, p3, p1];
    if (top2.price < top1.price && low2.price > low1.price && top1.price - low1.price >= minHeight * range) out.push({ name: "Triangle", points: [p4, p3, p2, p1], top: [top1, top2], bottom: [low1, low2] });
  }
  return out;
}

/**
 * Double tops and bottoms, head and shoulders and triangles: [{ name, i, up, points, at }]. A pattern counts
 * only when a candle closes through its neckline or edge, and is placed on that candle. It is dropped when
 * price closes past its extreme first, or after `wait` bars.
 */
export function chartPatternEvents(bars, { left, right, tolerance, minHeight, wait }, end = bars.length) {
  const out = [], range = atr(bars, ATR_LENGTH), turns = [];
  let waiting = [];
  walk(end, swings(bars, left, right, end), (i, fresh) => {
    for (const s of fresh) {
      const last = turns.at(-1);
      if (last?.high !== s.high) turns.push(s);
      else if (s.high ? s.price > last.price : s.price < last.price) turns[turns.length - 1] = s;
      else continue;
      if (turns.length > 5) turns.shift();
      for (const p of shapesOf(turns, tolerance, minHeight, range[i])) {
        waiting = waiting.filter(w => w.name !== p.name); // the newest reading of the same shape replaces it
        waiting.push({ ...p, at: s.at, last: s.i });
      }
    }
    const c = bars[i].c;
    waiting = waiting.filter(p => {
      if (i - p.at > wait) return false;
      let up = p.up;
      if (p.top) {
        const high = lineAt(...p.top, i), low = lineAt(...p.bottom, i);
        if (high <= low) return false; // the edges have met
        if (c <= high && c >= low) return true;
        up = c > high;
      } else {
        if (up ? c < p.limit : c > p.limit) return false;
        const neck = p.neck[0] === p.neck[1] ? p.neck[0].price : lineAt(...p.neck, i);
        if (up ? c <= neck : c >= neck) return true;
      }
      out.push({ name: p.name, i, up, points: p.points, at: p.at, last: p.last });
      return false;
    });
  });
  return out;
}

export const chartPatterns = {
  id: "chartpatterns", title: "Chart Patterns", group: "Structure", position: "overlay", needs: ["bars"], titleInputs: ["left", "right"], minBars: swingBars,
  description: "Double tops and bottoms, head and shoulders, and triangles made of confirmed swings. A pattern is drawn only when a candle closes through its neckline or edge, and its name sits on that candle.",
  inputs: [
    SIDES, ...swingInputs(5, 3),
    inp.num("tolerance", "How level tops must be (average ranges)", 0.6, { min: 0.05, max: 10, step: 0.05, group: "Shape" }),
    inp.num("minHeight", "Smallest height (average ranges)", 2, { min: 0, max: 50, step: 0.1, group: "Shape" }),
    inp.num("wait", "Longest wait for the break (candles)", 40, { min: 1, max: 500, step: 1, group: "Shape" }),
    inp.bool("doubles", "Double tops and bottoms", true, "Patterns"), inp.bool("heads", "Head and shoulders", true, "Patterns"), inp.bool("triangles", "Triangles", true, "Patterns"),
    limitInput(20),
  ],
  compute(ctx) {
    const { bars, inputs, tick } = ctx, r = emptyResult(), [up, down = up] = inputs.colors;
    const wanted = e => (e.name === "Triangle" ? inputs.triangles : e.name.startsWith("Double") ? inputs.doubles : inputs.heads);
    for (const e of chartPatternEvents(bars, inputs, setup(ctx).end).filter(wanted).slice(-inputs.maxMarks)) {
      const color = e.up ? up : down, path = [...e.points, { i: e.i, price: bars[e.i].c }];
      for (let k = 1; k < path.length; k++) r.shapes.push(segment(bars, path[k - 1].i, path[k - 1].price, path[k].i, path[k].price, color, { dash: false }));
      r.shapes.push(label(bars, e.i, e.up, e.name, color,
        `${e.name}: closed ${e.up ? "above" : "below"} at ${fmtPrice(bars[e.i].c, tick)}\nLast swing ${plural(e.i - e.last)} earlier, confirmed ${plural(e.at - e.last)} after it`));
    }
    return finish(r, swingNote(inputs.right), "No pattern was completed in the loaded candles.");
  },
};

// ------------------------------------------------------------------ Naked levels

const NAKED = [["h", "High", "showHigh"], ["l", "Low", "showLow"], ["c", "Close", "showClose"]];

/**
 * Highs, lows and closes of finished sessions or weeks: [{ i, price, field, touched }]. `i` is the first bar of
 * the next period, where the level becomes known; `touched` is the first bar whose range includes it, or -1.
 */
export function nakedLevelList(bars, { anchor, periodsBack }, { symbol = "", step = barStep(bars), end = bars.length } = {}) {
  const periods = anchoredPeriods(bars, anchor, symbol, step), out = [];
  for (let k = Math.max(1, periods.length - periodsBack); k < periods.length; k++) {
    const p = periods[k - 1], i = periods[k].first;
    if (!p.whole || i >= end) continue;
    for (const [field] of NAKED) {
      let touched = -1;
      for (let j = i; j < end && touched < 0; j++) if (bars[j].l <= p[field] && bars[j].h >= p[field]) touched = j;
      out.push({ i, price: p[field], field, touched });
    }
  }
  return out;
}

export const nakedLevels = {
  id: "nakedlevels", title: "Naked Levels", group: "Structure", position: "overlay", needs: ["bars"], titleInputs: ["period"], intervals: { max: 14400 },
  description: "Highs, lows and closes of earlier days or weeks that price has not traded at since. A level starts when its day or week is over and ends at the first candle to touch it.",
  inputs: [
    colorInput(["theme:line3", "theme:line6", "theme:line2"], ["High", "Low", "Close"]), inp.width(),
    inp.select("period", "Levels from each", "Day", ["Day", "Week"]),
    inp.num("periodsBack", "Days or weeks back", 20, { min: 1, max: 60, step: 1 }),
    ...NAKED.map(([, name, flag]) => inp.bool(flag, name, true, "Levels")),
    inp.bool("showTouched", "Keep touched levels", true, "Display"),
  ],
  compute(ctx) {
    const { bars, inputs, symbol, tick } = ctx, r = emptyResult(), { step, end } = setup(ctx);
    const list = nakedLevelList(bars, { anchor: inputs.period === "Week" ? "week" : "session", periodsBack: inputs.periodsBack }, { symbol, step, end });
    for (const v of list) {
      const k = NAKED.findIndex(x => x[0] === v.field), color = inputs.colors[k] ?? inputs.colors[0], open = v.touched < 0;
      if (!inputs[NAKED[k][2]] || (!open && !inputs.showTouched)) continue;
      const text = `${NAKED[k][1]} ${fmtPrice(v.price, tick)}`;
      r.shapes.push({ ...segment(bars, v.i, v.price, open ? v.i : v.touched, v.price, color, { width: inputs.width, dash: !open }), ...(open ? { extend: true } : {}) },
        { kind: "label", i: v.i, t: bars[v.i].t, price: v.price, position: "above", size: 10, text, color });
    }
    return finish(r, "", list.length ? "Every level in range has been traded at since." : "No finished day or week is fully loaded.");
  },
};

export const structureExtraIndicators = [
  liquiditySweeps, sessionSweeps, fairValueGap, gapFill, breakoutRetest, structureShift, rangeBoxes, candlePatterns, chartPatterns, nakedLevels,
];
