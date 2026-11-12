// Building blocks shared by indicator definitions: input descriptors, plot constructors and the
// oscillator "levels + zone + smoothing" block several pane indicators share.

import { alpha, LEVEL_COLOR } from "./color.js";
import { movingAverage, stdev, source as sourceOf } from "./math.js";

export const SOURCES = ["close", "open", "high", "low", "hl2", "hlc3", "ohlc4"];

export const inp = {
  colors: (dflt, label = "Colors") => ({ name: "colors", label, type: "color[]", default: dflt }),
  color: (name, dflt, label, group) => ({ name, label, type: "color", default: dflt, group }),
  width: (dflt = 1, label = "Width", name = "width") => ({ name, label, type: "number", default: dflt, min: 1, max: 10, step: 1 }),
  smooth: (dflt = false) => ({ name: "smooth", label: "Smooth", type: "boolean", default: dflt }),
  source: () => ({ name: "source", label: "Source", type: "source", default: "close", options: SOURCES }),
  num: (name, label, dflt, extra = {}) => ({ name, label, type: "number", default: dflt, ...extra }),
  bool: (name, label, dflt, group) => ({ name, label, type: "boolean", default: dflt, group }),
  select: (name, label, dflt, options, group) => ({ name, label, type: "select", default: dflt, options, group }),
};

/** Inputs for overbought / oversold levels, zone and extreme colouring. */
export const levelInputs = (ob, os) => [
  inp.num("overbought", "Overbought", ob, { group: "Levels" }),
  inp.num("oversold", "Oversold", os, { group: "Levels" }),
  inp.bool("showZone", "Zone", true, "Levels"),
  inp.bool("colorExtremes", "Color Extremes", true, "Levels"),
];

export const SMOOTHING_TYPES = ["None", "SMA", "SMA + Bollinger Bands", "EMA", "RMA", "WMA", "VWMA"];
export const smoothingInputs = () => [
  inp.select("smoothingType", "Smoothing", "None", SMOOTHING_TYPES, "Smoothing"),
  inp.num("smoothingLength", "Smoothing Length", 14, { min: 1, step: 1, group: "Smoothing" }),
  inp.num("bbStdDev", "BB StdDev", 2, { min: 0, step: 0.1, group: "Smoothing" }),
];

export function line(id, title, values, color, width = 1, extra = {}) {
  return { id, title, type: "line", color, width, values, ...extra };
}

/** Per-bar colour from a 0/1/2 extreme state: base, above overbought, below oversold. */
export function extremeColors(values, base, bull, bear, ob, os, enabled) {
  if (!enabled) return undefined;
  const out = new Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    out[i] = v > ob ? bull : v < os ? bear : base;
  }
  return out;
}

/** Dashed overbought / oversold lines, dotted middle line, optional zone fill between them. */
export function levelBlock(result, inputs, middle, zoneColor) {
  result.levels.push(
    { value: inputs.overbought, color: LEVEL_COLOR, dash: true },
    { value: middle, color: LEVEL_COLOR, dash: true, style: "dotted" },
    { value: inputs.oversold, color: LEVEL_COLOR, dash: true },
  );
  if (inputs.showZone) result.fills.push({ from: inputs.overbought, to: inputs.oversold, color: alpha(zoneColor, 6) });
}

/** Optional moving average (and Bollinger band) of an oscillator. */
export function smoothingBlock(result, inputs, values, bars, prefix, maColor) {
  const type = inputs.smoothingType;
  if (!type || type === "None") return;
  const len = inputs.smoothingLength;
  const maType = type === "SMA + Bollinger Bands" ? "SMA" : type;
  const ma = movingAverage(maType, values, len, sourceOf(bars, "volume"));
  const w = inputs.width ?? inputs.lineWidth ?? 1;
  result.plots.push(line("ma", `${prefix}-based MA`, ma, maColor, w, { smooth: inputs.smooth }));
  if (type === "SMA + Bollinger Bands") {
    const sd = stdev(values, len);
    const up = new Float64Array(values.length);
    const dn = new Float64Array(values.length);
    for (let i = 0; i < values.length; i++) {
      up[i] = ma[i] + inputs.bbStdDev * sd[i];
      dn[i] = ma[i] - inputs.bbStdDev * sd[i];
    }
    const c = alpha(maColor, 45);
    result.plots.push(line("maUpper", "Smoothing Upper Band", up, c, w, { smooth: inputs.smooth }));
    result.plots.push(line("maLower", "Smoothing Lower Band", dn, c, w, { smooth: inputs.smooth }));
  }
}

export const emptyResult = () => ({ plots: [], fills: [], levels: [], shapes: [] });

/** Explain an unavailable source in the pane instead of silently drawing an empty result. */
export function noteBox(result, title, message) {
  result.table = { position: "top_left", rows: [[title, message]] };
  return result;
}
