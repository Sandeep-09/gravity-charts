// Cloud 10/20 overlay: EMA 10/20 pair, double-smoothed 30/60 directional cloud and anchored VWAP.

import { ema, source } from "./lib/math.js";
import { alpha } from "./lib/color.js";
import { emptyResult, inp, line } from "./lib/common.js";
import { loadedVwapSeries, vwapSeries } from "./orderflow.js";

/**
 * Compute EMA 10/20, double-smoothed 30/60 cloud EMAs and anchored VWAP for Cloud 10/20.
 * With `loadedVwap` the VWAP is NaN until its anchor is loaded. CLOUD V 1.0 and V 2.0 leave it off: they
 * read a NaN VWAP as "no filter", so blank values would add signals.
 */
export function cloud1020Series(bars, inputs = {}, symbol = "", { loadedVwap = false, chartTf, inner } = {}) {
  const src = source(bars, inputs.source ?? "close");
  const smooth = inputs.smoothPeriod ?? 2;
  const e10 = ema(src, inputs.ema10Period ?? 10);
  const e20 = ema(src, inputs.ema20Period ?? 20);
  const fast = ema(src, inputs.cloudFastPeriod ?? 30);
  const slow = ema(src, inputs.cloudSlowPeriod ?? 60);
  if (inner) { inner.fast = fast.at(-2); inner.slow = slow.at(-2); }
  const s30 = ema(fast, smooth);
  const s60 = ema(slow, smooth);
  const anchor = (inputs.vwapAnchor || "Session").toLowerCase();
  const vwap = loadedVwap ? loadedVwapSeries(bars, source(bars, "hlc3"), anchor, symbol, chartTf) : vwapSeries(bars, source(bars, "hlc3"), anchor, symbol);
  return { e10, e20, s30, s60, vwap };
}

export const cloud1020 = {
  id: "cloud1020",
  title: "Cloud 10/20",
  group: "Moving Averages",
  position: "overlay",
  needs: ["bars"],
  titleInputs: ["ema10Period", "ema20Period", "cloudFastPeriod", "cloudSlowPeriod"],
  description: "10,20 EMA overlay with smoothed 30/60 EMA directional cloud and session VWAP.",
  inputs: [
    inp.num("ema10Period", "EMA 10 Length", 10, { min: 1, max: 500, step: 1, group: "EMAs" }),
    inp.num("ema20Period", "EMA 20 Length", 20, { min: 1, max: 500, step: 1, group: "EMAs" }),
    inp.color("ema10Color", "theme:line1", "EMA 10 Color", "EMAs"),
    inp.color("ema20Color", "theme:line2", "EMA 20 Color", "EMAs"),
    inp.bool("showEmas", "Show EMA 10 / 20", true, "EMAs"),
    inp.num("cloudFastPeriod", "Cloud Fast EMA", 30, { min: 1, max: 500, step: 1, group: "Cloud" }),
    inp.num("cloudSlowPeriod", "Cloud Slow EMA", 60, { min: 1, max: 500, step: 1, group: "Cloud" }),
    inp.num("smoothPeriod", "Cloud Smoothing EMA", 2, { min: 1, max: 50, step: 1, group: "Cloud" }),
    inp.color("cloudLineColor", "theme:muted", "Cloud Line Color", "Cloud"),
    inp.color("bullColor", "theme:up", "Bullish Cloud Color", "Cloud"),
    inp.color("bearColor", "theme:down", "Bearish Cloud Color", "Cloud"),
    inp.num("cloudOpacity", "Cloud Opacity %", 20, { min: 0, max: 100, step: 1, group: "Cloud" }),
    inp.bool("showCloud", "Show Cloud Fill", true, "Cloud"),
    inp.bool("showCloudLines", "Show Cloud Lines", true, "Cloud"),
    inp.bool("showVwap", "Show VWAP", true, "VWAP"),
    inp.select("vwapAnchor", "VWAP Anchor", "Session", ["Session", "Week", "Month"], "VWAP"),
    inp.color("vwapColor", "theme:line8", "VWAP Color", "VWAP"),
    inp.num("vwapOpacity", "VWAP Opacity %", 75, { min: 0, max: 100, step: 1, group: "VWAP" }),
    { ...inp.width(1, "Line Width"), group: "Display" },
    { ...inp.smooth(false), group: "Display" },
    { ...inp.source(), group: "Display" },
  ],
  compute({ bars, inputs, symbol, chartTf }) {
    if (!bars.length) return emptyResult();
    const r = emptyResult();
    const { e10, e20, s30, s60, vwap } = cloud1020Series(bars, inputs, symbol, { loadedVwap: true, chartTf });
    const sm = { smooth: inputs.smooth };

    if (inputs.showEmas) {
      r.plots.push(line("e10", "EMA 10", e10, inputs.ema10Color, inputs.width, sm));
      r.plots.push(line("e20", "EMA 20", e20, inputs.ema20Color, inputs.width, sm));
    }

    if (inputs.showCloud || inputs.showCloudLines) {
      const cloudOpts = { ...sm, visible: inputs.showCloudLines, priceLabel: false };
      r.plots.push(line("s30", "Smoothed EMA 30", s30, inputs.cloudLineColor, inputs.width, cloudOpts));
      r.plots.push(line("s60", "Smoothed EMA 60", s60, inputs.cloudLineColor, inputs.width, cloudOpts));
    }

    if (inputs.showCloud && inputs.cloudOpacity > 0) {
      const bullFill = alpha(inputs.bullColor, inputs.cloudOpacity);
      const bearFill = alpha(inputs.bearColor, inputs.cloudOpacity);
      const colors = new Array(bars.length);
      for (let i = 0; i < bars.length; i++) colors[i] = s30[i] > s60[i] ? bullFill : bearFill;
      r.fills.push({ from: "s30", to: "s60", color: bullFill, colors });
    }

    if (inputs.showVwap) {
      r.plots.push(line("vwap", "VWAP", vwap.vwap, alpha(inputs.vwapColor, inputs.vwapOpacity), inputs.width, { ...sm, breaks: vwap.breaks }));
      if (!vwap.anchored) r.status = `VWAP: ${inputs.vwapAnchor.toLowerCase()} open not loaded · scroll back to load it`;
    }

    if (!r.plots.length) r.status = "All Cloud 10/20 layers hidden";
    return r;
  },
};
