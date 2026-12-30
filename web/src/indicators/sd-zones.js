// Supply / demand zones from base candles (NQ, GC and every NSE symbol: NIFTY, NIFTY_SPOT, F&O stocks).
//
// A base candle has a small body: |close - open| <= baseRatio x (high - low). Any other candle is an
// "excite" candle. A zone forms where one or more base candles are followed by an excite candle (the
// leg-out). A bullish leg-out makes a demand zone and a bearish one a supply zone. By default the leg-out
// must close past the last base's wick: above its high for demand, below its low for supply.
//
// Zone life: a zone is fresh until a later candle's wick enters it, then "tested" (grey). It ends
// when price goes through the far side (by wick, or by close when "Zone ends on" = Close).
//
// Higher-timeframe zones (the "master switch") are built from server bars of that timeframe
// (ctx.htfBars[tfSeconds]), using closed candles only, so they do not repaint.

import { alpha } from "./lib/color.js";
import { inp } from "./lib/common.js";
import { atr } from "./lib/math.js";
import { tradingDay, tradingDayStart } from "./lib/session.js";
import { isNseSymbol } from "../util.js";

const HTF = [
  { name: "tf15", sec: 900, label: "15m" },
  { name: "tf30", sec: 1800, label: "30m" },
  { name: "tf60", sec: 3600, label: "1h" },
  { name: "tf240", sec: 14400, label: "4h" },
  { name: "tf1D", sec: 86400, label: "1D" },
];
const GREY = "#B2B5BE";

// Zones need a known session calendar for the 4h resample: CME (NQ/GC) or NSE (09:15 IST open).
export const supportsZonesSymbol = (symbol = "") =>
  /^(M?NQ|M?GC)([FGHJKMNQUVXZ]\d{1,2})?$/.test(String(symbol).toUpperCase()) || isNseSymbol(symbol);

export function tfLabel(sec) {
  if (sec % 86400 === 0) return `${sec / 86400}D`;
  if (sec % 3600 === 0) return `${sec / 3600}h`;
  if (sec % 60 === 0) return `${sec / 60}m`;
  return `${sec}s`;
}

/** Higher timeframes (seconds) to fetch for a chart of `chartTf` seconds. */
export function zoneFrames(inputs, chartTf) {
  if (!inputs.htfOn) return [];
  return HTF.filter((f) => inputs[f.name] && f.sec > chartTf && f.sec % chartTf === 0).map((f) => f.sec);
}

/** Timeframe to request from the server for zone timeframe `sec`. 4h is rebuilt from 1h (see sessionResample). */
export const zoneSourceTf = (sec) => (sec === 14400 ? 3600 : sec);

/**
 * Group finer bars into `sec`-second candles anchored at the session open (18:00 New York for CME,
 * 09:15 IST for NSE), as TradingView does for 4h. The server's own 4h buckets follow fixed UTC boundaries instead.
 */
export function sessionResample(bars, sec, symbol = "") {
  const out = [];
  let cur = null;
  for (const b of bars) {
    const open = tradingDayStart(tradingDay(b.t, symbol), symbol);
    const t = open + Math.floor((b.t - open) / (sec * 1000)) * sec * 1000;
    if (!cur || cur.t !== t) { cur = { t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0 }; out.push(cur); }
    else { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; cur.v += b.v || 0; }
  }
  return out;
}

const isBase = (b, ratio) => {
  const range = b.h - b.l;
  return !(range > 0) || Math.abs(b.c - b.o) <= ratio * range;
};

/**
 * Find zone candidates in closed bars. Returns
 * {dir: 1 demand | -1 supply, top, bot, t (box start), iOut (leg-out index), atr} in creation order.
 */
export function findZones(bars, o) {
  const n = bars.length, zones = [];
  if (n < 2) return zones;
  const a = atr(bars, 14);
  const base = bars.map((b) => isBase(b, o.baseRatio));
  const bounds = (list, dir) => {
    let top = -Infinity, bot = Infinity;
    for (const b of list) {
      const bodyHi = Math.max(b.o, b.c), bodyLo = Math.min(b.o, b.c);
      if (o.marking === "Wick to wick") { top = Math.max(top, b.h); bot = Math.min(bot, b.l); }
      else if (dir > 0) { top = Math.max(top, bodyHi); bot = Math.min(bot, b.l); }
      else { top = Math.max(top, b.h); bot = Math.min(bot, bodyLo); }
    }
    if (!(top > bot)) { // a flat doji body: fall back to the full candle
      top = Math.max(...list.map((b) => b.h)); bot = Math.min(...list.map((b) => b.l));
    }
    return { top, bot };
  };
  for (let i = 1; i < n; i++) {
    const out = bars[i];
    // Leg-out: body above legOutBody of its range. Slightly below baseRatio, so a candle can be both
    // (e.g. 0.57 with the defaults) and still push price out of the base before it.
    const outRange = out.h - out.l;
    if (!(outRange > 0) || Math.abs(out.c - out.o) <= o.legOutBody * outRange) continue;
    const dir = out.c > out.o ? 1 : out.c < out.o ? -1 : 0;
    if (!dir) continue;
    if (base[i - 1]) {
      let j = i - 1;
      while (j - 1 >= 0 && base[j - 1] && i - j < o.maxBases) j--;
      const last = bars[i - 1];
      if (o.closePast && (dir > 0 ? !(out.c > last.h) : !(out.c < last.l))) continue;
      if (o.legOutFilter && o.legOutMult > 0) {
        let avg = 0;
        for (let k = j; k < i; k++) avg += bars[k].h - bars[k].l;
        avg /= i - j;
        if (out.h - out.l < o.legOutMult * avg) continue;
      }
      const group = o.boxType === "Base group" ? bars.slice(j, i) : [last];
      zones.push({ dir, ...bounds(group, dir), t: group[0].t, iOut: i, atr: a[i] });
    } else if (o.turnBoxes) {
      // No base: an excite candle immediately reversed by an opposite excite candle.
      const prev = bars[i - 1];
      const pdir = prev.c > prev.o ? 1 : prev.c < prev.o ? -1 : 0;
      if (pdir === -dir && (dir > 0 ? out.c > prev.h : out.c < prev.l)) {
        zones.push({ dir, ...bounds([prev], dir), t: prev.t, iOut: i, atr: a[i], turn: true });
      }
    }
  }
  return zones;
}

/** Walk a zone through later bars: tested when a wick enters it, ended when price passes through. */
export function zoneLife(z, bars, from, endOn) {
  z.tested = false; z.ended = false; z.tEnd = null;
  for (let k = from; k < bars.length; k++) {
    const b = bars[k];
    if (b.t < z.tFrom) continue;
    if (z.dir > 0 ? b.l <= z.top : b.h >= z.bot) z.tested = true;
    const through = endOn === "Close" ? (z.dir > 0 ? b.c < z.bot : b.c > z.top) : (z.dir > 0 ? b.l < z.bot : b.h > z.top);
    if (through) { z.ended = true; z.tEnd = b.t; return z; }
  }
  return z;
}

/**
 * Zones for one timeframe. `bars` are the closed bars the zones form on; `later` are finer bars that
 * continue after them (the chart's own bars for a higher timeframe), used only for zone life.
 */
export function buildZones(bars, tfSec, inputs, later = []) {
  const n0 = Math.max(0, bars.length - inputs.calcBars);
  const used = bars.slice(n0);
  const zones = findZones(used, inputs);
  const lastClosedEnd = used.length ? used[used.length - 1].t + tfSec * 1000 : 0;
  const tail = later.filter((b) => b.t >= lastClosedEnd);
  const seq = used.concat(tail);
  for (const z of zones) {
    z.tFrom = used[z.iOut].t + tfSec * 1000; // life starts after the leg-out candle closes
    z.tOut = z.tFrom;
    z.tf = tfSec;
    zoneLife(z, seq, z.iOut + 1, inputs.endOn);
  }
  if (inputs.noOverlap) {
    for (let k = 0; k < zones.length; k++) {
      const z = zones[k];
      for (let m = 0; m < k; m++) {
        const y = zones[m];
        if (y.dir === z.dir || y.t >= z.t) continue;
        const aliveAtBirth = !y.ended || y.tEnd > z.tOut;
        if (aliveAtBirth && !y.ended && y.bot < z.top && z.bot < y.top) { z.hidden = true; break; }
      }
    }
  }
  return zones;
}

/** Pick the zones to draw: fresh ones, the nearest tested ones and (optionally) ended history. */
export function selectZones(zones, inputs, price) {
  const keep = [];
  for (const dir of [1, -1]) {
    const side = zones.filter((z) => z.dir === dir && !z.hidden);
    const fresh = side.filter((z) => !z.ended && !z.tested).slice(-inputs.maxPerSide);
    keep.push(...fresh);
    if (inputs.showTested || inputs.showHistory) {
      let tested = side.filter((z) => !z.ended && z.tested);
      if (!inputs.showHistory) {
        const mid = (z) => Math.abs((z.top + z.bot) / 2 - price);
        tested = tested.sort((p, q) => mid(p) - mid(q)).slice(0, inputs.maxTested);
      }
      keep.push(...tested);
    }
    if (inputs.showHistory || inputs.keepEnded) keep.push(...side.filter((z) => z.ended).slice(-inputs.maxPerSide));
  }
  return keep.sort((p, q) => p.t - q.t);
}

const ZONE_INPUTS = [
  // 1. Zones
  inp.bool("showDemand", "Demand zones", true, "Zones"),
  inp.color("demandColor", "#22AB94", "Demand colour", "Zones"),
  inp.bool("showSupply", "Supply zones", true, "Zones"),
  inp.color("supplyColor", "#F23645", "Supply colour", "Zones"),
  inp.select("boxType", "Box", "Last base", ["Last base", "Base group"], "Zones"),
  inp.bool("turnBoxes", "Turn boxes (no base, excite against excite)", false, "Zones"),
  inp.bool("noOverlap", "Hide a zone that overlaps an older live zone of the other side", true, "Zones"),
  inp.select("marking", "Marking", "Body to wick", ["Body to wick", "Wick to wick"], "Zones"),
  { ...inp.num("outlineWidth", "Outline width", 1, { min: 0, max: 4, step: 1 }), group: "Zones" },
  inp.bool("lightenThick", "Draw very thick zones lighter", true, "Zones"),
  { ...inp.num("thickAtr", "Very thick: taller than x times ATR(14)", 2.5, { min: 0.5, max: 20, step: 0.1 }), group: "Zones" },
  // 2. Candles
  { ...inp.num("baseRatio", "Base candle (body / range at most)", 0.6, { min: 0.05, max: 1, step: 0.05 }), group: "Candles" },
  { ...inp.num("legOutBody", "Leg-out candle (body / range above)", 0.55, { min: 0.05, max: 1, step: 0.01 }), group: "Candles" },
  { ...inp.num("maxBases", "Max base candles", 6, { min: 1, max: 20, step: 1 }), group: "Candles" },
  inp.bool("closePast", "Leg-out must close past the base's wick", true, "Candles"),
  inp.bool("legOutFilter", "Leg-out filter (skip weak leg-outs)", false, "Candles"),
  { ...inp.num("legOutMult", "Leg-out range at least x the bases' average range", 1.5, { min: 0, max: 10, step: 0.1 }), group: "Candles" },
  // 3. Zone life
  inp.bool("showTested", "Show tested zones (grey)", true, "Zone life"),
  { ...inp.num("maxTested", "Max tested zones per side (nearest to price)", 3, { min: 0, max: 50, step: 1 }), group: "Zone life" },
  inp.bool("showHistory", "Show history zones (all tested and ended)", false, "Zone life"),
  inp.select("endOn", "Zone ends when price goes through by", "Wick", ["Wick", "Close"], "Zone life"),
  inp.bool("testedGrey", "Colour tested zones grey", true, "Zone life"),
  inp.bool("keepEnded", "Keep ended zones (stop at the end)", false, "Zone life"),
  { ...inp.num("maxPerSide", "Max zones per side", 500, { min: 1, max: 2000, step: 1 }), group: "Zone life" },
  { ...inp.num("calcBars", "Calculated bars", 5000, { min: 100, max: 20000, step: 100 }), group: "Zone life" },
  // 4. Higher timeframes
  inp.bool("htfOn", "Show higher-timeframe zones (master switch)", true, "Higher timeframes"),
  inp.bool("hideOwn", "Hide this chart's own zones", true, "Higher timeframes"),
  ...HTF.map((f) => inp.bool(f.name, `${f.label} zones`, f.sec === 1800, "Higher timeframes")),
  { ...inp.num("htfTransparency", "Higher-timeframe zone transparency (0-100)", 78, { min: 0, max: 100, step: 1 }), group: "Higher timeframes" },
  inp.bool("showLabels", "Timeframe labels", true, "Higher timeframes"),
];

export const sdZones = {
  id: "sdZones", title: "S/D Zones", group: "Structure", position: "overlay", needs: ["bars", "htfBars"],
  supportsSymbol: supportsZonesSymbol,
  zoneFrames,
  zoneSourceTf,
  inputs: ZONE_INPUTS,
  compute({ bars, inputs, symbol, chartTf, htfBars = {} }) {
    const result = { plots: [], fills: [], levels: [], shapes: [] };
    if (!supportsZonesSymbol(symbol)) { result.status = "S/D Zones: NQ, GC and NSE symbols only"; return result; }
    if (!bars.length) return result;
    const tf = chartTf || Math.round((bars.length > 1 ? bars[bars.length - 1].t - bars[bars.length - 2].t : 60000) / 1000);
    const price = bars[bars.length - 1].c;
    const frames = zoneFrames(inputs, tf);
    const sameTfSelected = inputs.htfOn && HTF.some((f) => inputs[f.name] && f.sec === tf);
    const showOwn = !inputs.htfOn || !inputs.hideOwn || sameTfSelected || !frames.length;
    const all = [];
    const notes = [];
    if (showOwn) {
      const closed = bars.slice(0, -1); // the last chart bar is still forming
      all.push(...selectZones(buildZones(closed, tf, inputs, bars.slice(-1)), inputs, price).map((z) => ({ ...z, own: true })));
    }
    for (const sec of frames) {
      const src = htfBars[zoneSourceTf(sec)];
      const hb = src && zoneSourceTf(sec) !== sec ? sessionResample(src, sec, symbol) : src;
      if (!hb) { notes.push(`${tfLabel(sec)} loading`); continue; }
      const lastEnd = bars[bars.length - 1].t + tf * 1000;
      const closed = hb.filter((b) => b.t + sec * 1000 <= lastEnd);
      all.push(...selectZones(buildZones(closed, sec, inputs, bars), inputs, price));
    }
    const htfFill = Math.max(0, 100 - inputs.htfTransparency);
    for (const z of all) {
      if ((z.dir > 0 && !inputs.showDemand) || (z.dir < 0 && !inputs.showSupply)) continue;
      const base = z.dir > 0 ? inputs.demandColor : inputs.supplyColor;
      const tested = z.tested && inputs.testedGrey;
      const col = tested ? GREY : base;
      let fillPct = z.own ? 22 : htfFill;
      if (inputs.lightenThick && Number.isFinite(z.atr) && z.top - z.bot > inputs.thickAtr * z.atr) fillPct *= 0.5;
      result.shapes.push({
        kind: "rect", t: z.t, t2: z.ended ? z.tEnd : null, price: z.top, price2: z.bot,
        color: alpha(col, fillPct), stroke: inputs.outlineWidth > 0 ? alpha(col, z.own ? 55 : Math.min(60, htfFill * 3)) : null,
        width: inputs.outlineWidth,
        text: inputs.showLabels ? tfLabel(z.tf) : "", textColor: alpha(col, 70),
        tooltip: `${tfLabel(z.tf)} ${z.dir > 0 ? "demand" : "supply"} ${z.bot}–${z.top}${z.tested ? " · tested" : " · fresh"}${z.ended ? " · ended" : ""}`,
      });
    }
    const counts = (d) => all.filter((z) => z.dir === d && !z.ended).length;
    result.status = [`${counts(1)} demand · ${counts(-1)} supply`, ...notes].join(" · ");
    return result;
  },
};
