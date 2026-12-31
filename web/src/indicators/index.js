import { sun, sunMain, sunGuide } from "./sun.js";
import { withTimeframe } from './lib/timeframe.js';
import { optionIndicators } from "./options-exposure.js";
// Indicator registry (see CONTRACT.md, "Indicator module interface").
//
//   import { INDICATORS } from "./indicators/index.js";
//   const res = INDICATORS.rsi.compute({ bars, inputs: { period: 21 }, tick: 0.25, symbol: "NQZ6" });
//
// `compute` fills missing inputs with their defaults, coerces types and clamps numbers to min/max
// before calling the indicator, so callers may pass a partial `inputs` object (or none).

import { ema_, hma_, sma_, vwma_, wma_ } from "./moving-averages.js";
import { cloud1020 } from "./cloud-1020.js";
import { cloudV1 } from "./cloud-v1.js";
import { cloudV2, cloudT5 } from "./cloud-v2.js";
import { bollinger, donchian, keltner } from "./bands.js";
import { awesome, aroon, cci, macd, mfi, momentum, roc, rsi, stoch, stochRsi, williamsR } from "./oscillators.js";
import { adl, cmf, obv, volume } from "./volume.js";
import { adx, atrInd, ichimoku, psar, supertrend } from "./trend.js";
import { pivots, zigzag } from "./structure.js";
import { barStats, cvd, volumeDelta, vwap } from "./orderflow.js";
import { tpo, sessionTpo, initialBalance, previousSession } from "./market-profile.js";
import { niftyMarketProfile } from "./nifty-market-profile.js";
import { deltaPercent, sessionDelta, footprintPoc, footprintImbalances } from "./flow-studies.js";
import { bigTrades, volumeBubbles } from "./trades.js";
import { sdZones } from "./sd-zones.js";

import { trendParityIndicators } from './parity-trend.js';
import { flowParityIndicators } from './parity-flow.js';
import { orderBookParityIndicators } from './parity-orderbook.js';
import { extParityIndicators } from './parity-ext.js';
import { momentradeIndicators } from './momentrade.js';

/** Merge `given` over the definition's defaults, coercing and clamping each value. */
export function resolveInputs(def, given = {}) {
  const out = {};
  for (const d of def.inputs) {
    let v = given?.[d.name];
    if (v === undefined || v === null) v = d.default;
    switch (d.type) {
      case "number": {
        v = Number(v);
        if (!Number.isFinite(v)) v = d.default;
        if (d.min !== undefined && v < d.min) v = d.min;
        if (d.max !== undefined && v > d.max) v = d.max;
        if (d.step !== undefined && Number.isInteger(d.step) && Number.isInteger(d.default)) v = Math.round(v);
        break;
      }
      case "boolean": v = v === true || v === "true" || v === 1; break;
      case "select":
      case "source": if (d.options && !d.options.includes(v)) v = d.default; break;
      case "color[]": if (!Array.isArray(v) || !v.length) v = d.default; break;
      default: break;
    }
    out[d.name] = v;
  }
  return out;
}

const timeframeStudies = [
  psar, supertrend, ichimoku, sma_, ema_, wma_, hma_, vwma_, cloud1020, cloudV1, cloudV2, cloudT5, bollinger, keltner, donchian,
  rsi, stochRsi, stoch, williamsR, cci, momentum, roc, awesome, macd, aroon, adx, atrInd, volume, obv, adl, cmf, mfi,
];

import { flowExtraIndicators } from "./flow-extra.js";
import { structureExtraIndicators } from "./structure-extra.js";
import { trendExtraIndicators } from "./trend-extra.js";
import { statisticsIndicators } from "./statistics.js";
import { volatilityRangeIndicators } from "./volatility-range.js";
import { optionSuite } from "./options-suite.js";

const LIST = [
  sun, sunMain, sunGuide,
  zigzag, pivots, sdZones, ...timeframeStudies,
  // order flow
  cvd, volumeDelta, vwap, barStats, bigTrades, volumeBubbles,
  tpo, sessionTpo, initialBalance, previousSession, niftyMarketProfile, deltaPercent, sessionDelta, footprintPoc, footprintImbalances, ...optionIndicators,
  ...trendParityIndicators, ...flowParityIndicators, ...orderBookParityIndicators, ...extParityIndicators,
  ...momentradeIndicators,
  ...flowExtraIndicators, ...structureExtraIndicators, ...trendExtraIndicators, ...statisticsIndicators, ...volatilityRangeIndicators,
];

// Reuses the existing shared feed; no additional broker/WebSocket subscriptions.
if (typeof window !== 'undefined') import('./parity-live-browser.js').catch(e => console.warn('[gravity] indicator bridge unavailable:', e));

function wrap(def) {
  const compute = def.compute;
  return Object.freeze({
    ...def,
    compute(ctx = {}) {
      const bars = Array.isArray(ctx.bars) ? ctx.bars : [];
      return compute({ ...ctx, bars, tick: ctx.tick ?? 0.01, inputs: resolveInputs(def, ctx.inputs) });
    },
  });
}

// The option suite reads snapshots of the chain, not candles, so it has no calculation timeframe.
export const INDICATORS = Object.freeze(Object.fromEntries([...LIST.map(withTimeframe), ...optionSuite].map((d) => [d.id, wrap(d)])));

/** Default inputs of an indicator, e.g. for a settings form. */
export const defaultInputs = (id) => resolveInputs(INDICATORS[id], {});
