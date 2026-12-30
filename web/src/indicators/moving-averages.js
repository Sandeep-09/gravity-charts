// Moving averages drawn on the price chart: SMA, EMA, WMA, HMA, VWMA.

import { ema, hullMa, shiftBack, sma, source, wma, vwma } from "./lib/math.js";
import { pick } from "./lib/color.js";
import { emptyResult, inp, line } from "./lib/common.js";
import { colorList } from "./tone.js";
import { needing, volumeMissing } from "./availability.js";

export { hullMa };

const offsetInput = () => inp.num("offset", "Offset", 0, { min: 0, max: 500, step: 1 });

function single(id, title, values, inputs) {
  const r = emptyResult();
  r.plots.push(line(id, title, values, pick(inputs.colors, 0), inputs.width, { smooth: inputs.smooth }));
  return r;
}

export const sma_ = {
  id: "sma", title: "SMA", group: "Moving Averages", position: "overlay", needs: ["bars"], titleInputs: ["period"],
  inputs: [colorList(["theme:line2", "Average"]), inp.width(), inp.num("period", "Period", 9, { min: 1, step: 1 }), inp.smooth(), inp.source()],
  compute: ({ bars, inputs }) => single("sma", "SMA", sma(source(bars, inputs.source), inputs.period), inputs),
};

export const ema_ = {
  id: "ema", title: "EMA", group: "Moving Averages", position: "overlay", needs: ["bars"], titleInputs: ["period"],
  inputs: [colorList(["theme:line1", "Average"]), inp.width(), inp.num("period", "Period", 9, { min: 1, step: 1 }), inp.smooth(), inp.source()],
  compute: ({ bars, inputs }) => single("ema", "EMA", ema(source(bars, inputs.source), inputs.period), inputs),
};

export const wma_ = {
  id: "wma", title: "WMA", group: "Moving Averages", position: "overlay", needs: ["bars"], titleInputs: ["period", "source"],
  inputs: [colorList(["theme:line5", "Average"]), inp.width(), inp.num("period", "Period", 9, { min: 1, step: 1 }), offsetInput(), inp.smooth(), inp.source()],
  compute: ({ bars, inputs }) => single("wma", "WMA", shiftBack(wma(source(bars, inputs.source), inputs.period), inputs.offset), inputs),
};

export const hma_ = {
  id: "hma", title: "HMA", group: "Moving Averages", position: "overlay", needs: ["bars"], titleInputs: ["period", "source"],
  inputs: [colorList(["theme:line4", "Average"]), inp.width(), inp.num("period", "Period", 9, { min: 2, step: 1 }), inp.smooth(), inp.source()],
  compute: ({ bars, inputs }) => single("hma", "HMA", hullMa(source(bars, inputs.source), inputs.period), inputs),
};

export const vwma_ = {
  id: "vwma", title: "VWMA", group: "Moving Averages", position: "overlay", needs: ["bars"], titleInputs: ["period", "source"],
  inputs: [colorList(["theme:line3", "Average"]), inp.width(), inp.num("period", "Period", 20, { min: 1, step: 1 }), offsetInput(), inp.smooth(), inp.source()],
  compute: needing(volumeMissing, ({ bars, inputs }) =>
    single("vwma", "VWMA", shiftBack(vwma(source(bars, inputs.source), source(bars, "volume"), inputs.period), inputs.offset), inputs)),
};
