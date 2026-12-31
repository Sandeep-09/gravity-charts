// Volume-based indicators: Volume, OBV, Accumulation/Distribution Line, Chaikin Money Flow.

import { nan, sma, source } from "./lib/math.js";
import { alpha, pick } from "./lib/color.js";
import { emptyResult, inp, line } from "./lib/common.js";
import { colorList } from "./tone.js";
import { needing, volumeMissing } from "./availability.js";

export const volume = {
  id: "volume", title: "Volume", group: "Volume", position: "pane", needs: ["bars"],
  inputs: [
    inp.width(), colorList(["theme:up", "Up bar"], ["theme:down", "Down bar"], ["theme:line2", "Average"]), inp.bool("showMa", "Show MA", true),
    inp.num("maLength", "MA Length", 20, { min: 1, step: 1 }), inp.bool("colorByPrevClose", "Color by previous close", false),
    inp.bool("highlightSpikes", "Highlight Spikes", true),
  ],
  compute: needing(volumeMissing, ({ bars, inputs }) => {
    const v = source(bars, "volume");
    const ma = sma(v, inputs.maLength);
    const up = pick(inputs.colors, 0);
    const down = pick(inputs.colors, 1);
    const tones = [up, down, alpha(up, 50), alpha(down, 50)];
    const colors = new Array(v.length);
    for (let i = 0; i < v.length; i++) {
      const b = bars[i];
      const isDown = inputs.colorByPrevClose ? i > 0 && b.c - bars[i - 1].c < 0 : b.c < b.o;
      const quiet = inputs.highlightSpikes && !(v[i] >= 2 * ma[i]);
      colors[i] = tones[(isDown ? 1 : 0) + (quiet ? 2 : 0)];
    }
    const r = emptyResult();
    r.plots.push({ id: "volume", title: "Volume", type: "histogram", color: up, width: inputs.width, values: v, colors });
    if (inputs.showMa) r.plots.push(line("ma", "Volume MA", ma, pick(inputs.colors, 2), inputs.width));
    return r;
  }),
};

export const obv = {
  id: "obv", title: "OBV", group: "Volume", position: "pane", needs: ["bars"],
  inputs: [colorList(["theme:line1", "OBV"]), inp.smooth(), inp.width()],
  compute: needing(volumeMissing, ({ bars, inputs }) => {
    const out = new Float64Array(bars.length);
    for (let i = 1; i < bars.length; i++) {
      const d = bars[i].c - bars[i - 1].c;
      out[i] = out[i - 1] + (d > 0 ? bars[i].v : d < 0 ? -bars[i].v : 0);
    }
    const r = emptyResult();
    r.plots.push(line("obv", "OBV", out, pick(inputs.colors, 0), inputs.width, { smooth: inputs.smooth }));
    return r;
  }),
};

/** Money flow volume: the close's place in the bar's range times volume (0 for a flat bar). */
function moneyFlowVolume(b) {
  const range = b.h - b.l;
  const x = range === 0 ? 0 : ((2 * b.c - b.l - b.h) / range) * b.v;
  return Number.isFinite(x) ? x : 0;
}

export const adl = {
  id: "adl", title: "ADL", group: "Volume", position: "pane", needs: ["bars"],
  inputs: [colorList(["theme:line1", "ADL"]), inp.width(), inp.smooth()],
  compute: needing(volumeMissing, ({ bars, inputs }) => {
    const out = new Float64Array(bars.length);
    let acc = 0;
    for (let i = 0; i < bars.length; i++) out[i] = acc += moneyFlowVolume(bars[i]);
    const r = emptyResult();
    r.plots.push(line("adl", "ADL", out, pick(inputs.colors, 0), inputs.width, { smooth: inputs.smooth }));
    return r;
  }),
};

export const cmf = {
  id: "cmf", title: "Chaikin Money Flow", group: "Volume", position: "pane", needs: ["bars"], titleInputs: ["length"],
  inputs: [colorList(["theme:line1", "Money flow"]), inp.width(), inp.num("length", "Length", 20, { min: 1, step: 1 }), inp.smooth()],
  compute: needing(volumeMissing, ({ bars, inputs }) => {
    const n = bars.length;
    const len = inputs.length;
    const out = nan(n);
    let mf = 0;
    let vol = 0;
    for (let i = 0; i < n; i++) {
      mf += moneyFlowVolume(bars[i]);
      vol += bars[i].v;
      if (i >= len) { mf -= moneyFlowVolume(bars[i - len]); vol -= bars[i - len].v; }
      if (i >= len - 1 && vol !== 0) out[i] = mf / vol;
    }
    const r = emptyResult();
    r.plots.push(line("cmf", "CMF", out, pick(inputs.colors, 0), inputs.width, { smooth: inputs.smooth }));
    r.levels.push({ value: 0, color: "theme:muted/70", dash: true });
    return r;
  }),
};
