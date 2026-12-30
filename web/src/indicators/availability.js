// Whether the loaded candles carry volume or trade sides at all. An index has prices only: a study of its volume
// would draw a flat zero line, which reads as a measurement. These studies return a `reason` instead.
import { emptyResult } from "./lib/common.js";

const hasVolume = (bars) => bars.some((b) => b.v > 0);
const hasFlow = (bars) => bars.some((b) => b.flowCoverage !== "unavailable" && (b.bv > 0 || b.sv > 0));

const NO_VOLUME = { kind: "unavailable", text: "Needs volume", detail: "The loaded candles have prices only, with no volume." };
const NO_FLOW = { kind: "needs-trades", text: "Needs trades", detail: "The loaded candles have no recorded buy and sell volume." };

export const volumeMissing = (bars) => (bars.length && !hasVolume(bars) ? NO_VOLUME : null);
export const flowMissing = (bars) => (bars.length && !hasFlow(bars) ? NO_FLOW : null);

/** A compute() that answers with the reason when `missing(bars)` finds one. */
export const needing = (missing, compute) => (ctx) => {
  const reason = missing(ctx.bars);
  return reason ? { ...emptyResult(), reason } : compute(ctx);
};
