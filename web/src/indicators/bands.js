// Price channels: Bollinger Bands, Keltner Channels, Donchian Channels.

import { atr, ema, highest, lowest, rma, shiftBack, sma, source, stdev, trueRange } from "./lib/math.js";
import { alpha, pick } from "./lib/color.js";
import { emptyResult, inp, line } from "./lib/common.js";
import { colorList } from "./tone.js";

const opacityInput = () => inp.num("bandOpacity", "Band Opacity", 6, { min: 0, max: 100, step: 1 });
const bandColors = () => colorList(["theme:line1", "Upper band and fill"], ["theme:line2", "Middle line"], ["theme:line1", "Lower band"]);

// Alert conditions: `alerts` on a definition is a list of { id, label, when(result, bars, i) }. `when` says whether
// the condition became true on bar i; ask it about closed bars only. It is false where the channel has no value.
const at = (result, id, i) => result.plots.find((p) => p.id === id)?.values[i] ?? NaN;
const crossedUp = (result, bars, i, id) => i > 0 && bars[i].c > at(result, id, i) && bars[i - 1].c <= at(result, id, i - 1);
const crossedDown = (result, bars, i, id) => i > 0 && bars[i].c < at(result, id, i) && bars[i - 1].c >= at(result, id, i - 1);

const KELTNER_ALERTS = [
  { id: "above-upper", label: "Close crosses above the upper band", when: (r, bars, i) => crossedUp(r, bars, i, "upper") },
  { id: "below-lower", label: "Close crosses below the lower band", when: (r, bars, i) => crossedDown(r, bars, i, "lower") },
  { id: "back-inside", label: "Close returns inside the channel", when: (r, bars, i) => {
    const inside = bars[i].c <= at(r, "upper", i) && bars[i].c >= at(r, "lower", i);
    return inside && i > 0 && (bars[i - 1].c > at(r, "upper", i - 1) || bars[i - 1].c < at(r, "lower", i - 1));
  } },
  { id: "basis-up", label: "Close crosses above the middle line", when: (r, bars, i) => crossedUp(r, bars, i, "basis") },
  { id: "basis-down", label: "Close crosses below the middle line", when: (r, bars, i) => crossedDown(r, bars, i, "basis") },
];

// A Donchian channel includes its own bar, so price can only leave the channel as it stood one bar earlier.
const broke = { up: (r, bars, i) => i > 0 && bars[i].h > at(r, "upper", i - 1), down: (r, bars, i) => i > 0 && bars[i].l < at(r, "lower", i - 1) };
const DONCHIAN_ALERTS = [
  { id: "new-high", label: "Price breaks the channel high", when: (r, bars, i) => broke.up(r, bars, i) && !broke.up(r, bars, i - 1) },
  { id: "new-low", label: "Price breaks the channel low", when: (r, bars, i) => broke.down(r, bars, i) && !broke.down(r, bars, i - 1) },
  { id: "basis-up", label: "Close crosses above the middle line", when: (r, bars, i) => crossedUp(r, bars, i, "basis") },
  { id: "basis-down", label: "Close crosses below the middle line", when: (r, bars, i) => crossedDown(r, bars, i, "basis") },
];

function channel(inputs, upper, basis, lower, titles) {
  const r = emptyResult();
  const c = inputs.colors;
  const w = inputs.width;
  const extra = { smooth: inputs.smooth, priceLabel: false };
  r.plots.push(line("upper", titles[0], upper, alpha(pick(c, 0), 80), w, extra));
  r.plots.push(line("basis", titles[1], basis, pick(c, 1), w, extra));
  r.plots.push(line("lower", titles[2], lower, alpha(pick(c, 2), 80), w, extra));
  r.fills.push({ from: "upper", to: "lower", color: alpha(pick(c, 0), inputs.bandOpacity) });
  return r;
}

export const bollinger = {
  id: "bb", title: "Bollinger Bands", group: "Bands & Channels", position: "overlay", needs: ["bars"], titleInputs: ["period", "stdDev"],
  inputs: [
    bandColors(), inp.width(1, "Line Width"), inp.num("period", "Period", 20, { min: 1, step: 1 }),
    inp.num("stdDev", "Standard Deviation", 2, { min: 0, step: 0.1 }), inp.smooth(), opacityInput(), inp.source(),
  ],
  compute({ bars, inputs }) {
    const src = source(bars, inputs.source);
    const mid = sma(src, inputs.period);
    const sd = stdev(src, inputs.period);
    const n = bars.length;
    const up = new Float64Array(n);
    const dn = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      up[i] = mid[i] + inputs.stdDev * sd[i];
      dn[i] = mid[i] - inputs.stdDev * sd[i];
    }
    return channel(inputs, up, mid, dn, ["Upper Band", "Middle Band", "Lower Band"]);
  },
};

export const keltner = {
  id: "keltner", title: "Keltner Channels", group: "Bands & Channels", position: "overlay", needs: ["bars"], titleInputs: ["period", "multiplier", "source"],
  alerts: KELTNER_ALERTS,
  inputs: [
    bandColors(), inp.num("period", "Period", 20, { min: 1, step: 1 }), inp.num("multiplier", "Multiplier", 2, { step: 0.1 }),
    inp.bool("useEma", "Exponential Basis", true),
    inp.select("bandStyle", "Band Style", "Average True Range", ["Average True Range", "True Range", "Range"]),
    inp.num("atrPeriod", "ATR Period", 10, { min: 1, step: 1 }), inp.width(1, "Line Width"), inp.smooth(), opacityInput(), inp.source(),
  ],
  compute({ bars, inputs }) {
    const src = source(bars, inputs.source);
    const basis = inputs.useEma ? ema(src, inputs.period) : sma(src, inputs.period);
    let width;
    if (inputs.bandStyle === "True Range") width = trueRange(bars);
    else if (inputs.bandStyle === "Range") {
      const range = new Float64Array(bars.length);
      for (let i = 0; i < bars.length; i++) range[i] = bars[i].h - bars[i].l;
      width = rma(range, inputs.period);
    } else width = atr(bars, inputs.atrPeriod);
    const n = bars.length;
    const up = new Float64Array(n);
    const dn = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      up[i] = basis[i] + inputs.multiplier * width[i];
      dn[i] = basis[i] - inputs.multiplier * width[i];
    }
    return channel(inputs, up, basis, dn, ["KC Upper", "KC Basis", "KC Lower"]);
  },
};

export const donchian = {
  id: "donchian", title: "Donchian Channels", group: "Bands & Channels", position: "overlay", needs: ["bars"], titleInputs: ["period"],
  alerts: DONCHIAN_ALERTS,
  inputs: [
    bandColors(), inp.num("period", "Period", 20, { min: 1, step: 1 }), inp.num("offset", "Offset", 0, { min: 0, max: 500, step: 1 }),
    inp.width(1, "Line Width"), inp.smooth(), opacityInput(),
  ],
  compute({ bars, inputs }) {
    const up = shiftBack(highest(source(bars, "high"), inputs.period), inputs.offset);
    const dn = shiftBack(lowest(source(bars, "low"), inputs.period), inputs.offset);
    const mid = new Float64Array(bars.length);
    for (let i = 0; i < bars.length; i++) mid[i] = (up[i] + dn[i]) / 2;
    return channel(inputs, up, mid, dn, ["DC Upper", "DC Basis", "DC Lower"]);
  },
};
