// CLOUD V 1.0 — Unified 10/20 Strategy Overlay (MS TRADES Parts 1–4, price/EMA/volatility/VWAP only; no OI or VIX).
// Combines:
//   - 10 EMA & 20 EMA (bold) + 3x HTF double-smoothed 30/60 directional Cloud + Session VWAP
//   - Volatility Shift & Complete Cluster detection (Low -> High expansion + Cup slope, filters High -> Low chop)
//   - 4 Entry Engines on closed bars (non-repainting):
//       1. Cluster Expansion (Continuation / Reversal / Neutral Cluster)
//       2. 5m/15m Trap Setup (LTF fakeout across 10/20 -> exact 3x Cloud rejection -> close back across 10/20)
//       3. 20 EMA / VWAP Pullback Re-Entry (in synced trend)
//       4. Trend Fading (exhaustion sideways transition -> swing break targeting 100% impulse origin)
//   - Rich multi-line hover reasoning on every mark (Entry, SL, CTC @ +1R, 1:3 Target, setup logic & filters)

import { rememberCloud, resumeCloud } from "./lib/cloud-live.js";
import { atr } from "./lib/math.js";
import { fmtPx } from "./lib/cloud-price.js";
import { alpha } from "./lib/color.js";
import { fade } from "./tone.js";
import { emptyResult, inp, line } from "./lib/common.js";
import { cloud1020Series } from "./cloud-1020.js";

const COL_LONG = "theme:up";
const COL_SHORT = "theme:down";
const COL_TRAP_L = "theme:line1";
const COL_TRAP_S = "theme:line2";
const COL_FADE_L = "theme:line4";
const COL_FADE_S = "theme:line6";

function decimalsForTick(tick) {
  if (!(tick > 0)) return 2;
  const s = String(tick);
  const dot = s.indexOf(".");
  return dot >= 0 ? Math.min(6, s.length - dot - 1) : 0;
}

function fmtSigned(v, dec) {
  if (!Number.isFinite(v)) return "—";
  return (v >= 0 ? "+" : "") + fmtPx(v, dec);
}

/**
 * Scan closed bars for CLOUD V 1.0 signals using 10/20 EMAs, 3x directional Cloud, ATR volatility shift, and optional VWAP.
 * Pure & deterministic — exported for direct unit testing.
 */
export function scanCloudV1(bars, inputs = {}, tick = 0.25, symbol = "") {
  const n = bars.length;
  const cached = resumeCloud(bars, inputs, tick, symbol);
  if (cached) return readout(bars, inputs, cached);
  const inner = {};
  const series = cloud1020Series(bars, inputs, symbol, { inner });
  const { e10, e20, s30, s60, vwap } = series;
  const atrArr = atr(bars, inputs.atrPeriod ?? 14);
  const signals = [];

  if (n < 30) {
    return { series, atrArr, signals, state: { sync: "Warmup", regime: "Warmup", magnetAtr: NaN } };
  }

  const dec = decimalsForTick(tick);
  const clusterLookback = inputs.clusterLookback ?? 6;
  const clusterAtrMult = inputs.clusterAtrMult ?? 1.15;
  const magnetAtrMult = inputs.magnetAtrMult ?? 2.0;
  const minBodyRatio = inputs.minBodyRatio ?? 0.42;
  const minSignalGap = inputs.minSignalGap ?? 8;
  const useVwapFilter = inputs.useVwapFilter !== false;
  const rrTarget = inputs.rrTarget ?? 3.0;
  const enableCluster = inputs.enableCluster !== false;
  const enableTrap = inputs.enableTrap !== false;
  const enablePullback = inputs.enablePullback !== false;
  const enableFade = inputs.enableFade !== false;

  const spread = new Float64Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(e10[i]) && Number.isFinite(e20[i]) && Number.isFinite(s30[i]) && Number.isFinite(s60[i])) {
      const hi = Math.max(e10[i], e20[i], s30[i], s60[i]);
      const lo = Math.min(e10[i], e20[i], s30[i], s60[i]);
      spread[i] = hi - lo;
    }
  }

  // Never trigger on the currently forming live bar (index n - 1).
  const lastClosed = n - 2;
  const warmup = Math.max(25, clusterLookback + 8);
  let lastSigBar = -999;
  let lastSigDir = 0;

  for (let i = warmup; i <= lastClosed; i++) {
    const b = bars[i];
    const curAtr = atrArr[i];
    if (!Number.isFinite(curAtr) || !(curAtr > 0) || !Number.isFinite(spread[i])) continue;

    const range = Math.max(b.h - b.l, tick);
    const body = Math.abs(b.c - b.o);
    const bodyRatio = body / range;
    const upperWick = b.h - Math.max(b.o, b.c);
    const lowerWick = Math.min(b.o, b.c) - b.l;
    const isBull = b.c > b.o;
    const isBear = b.c < b.o;
    const strongBull = isBull && bodyRatio >= minBodyRatio && upperWick / range <= 0.38;
    const strongBear = isBear && bodyRatio >= minBodyRatio && lowerWick / range <= 0.38;

    const cTop = Math.max(s30[i], s60[i]);
    const cBot = Math.min(s30[i], s60[i]);
    const eTop = Math.max(e10[i], e20[i]);
    const eBot = Math.min(e10[i], e20[i]);
    const cloudBull = s30[i] > s60[i];
    const cloudBear = s30[i] < s60[i];

    const vw = vwap.vwap[i];
    const hasVwap = useVwapFilter && Number.isFinite(vw);
    const vwapPct = hasVwap && vw !== 0 ? ((b.c - vw) / vw) * 100 : NaN;
    const vwapGapAtr = hasVwap ? Math.abs(e20[i] - vw) / curAtr : NaN;
    const prevVwapGap = hasVwap && Number.isFinite(vwap.vwap[i - 3]) && Number.isFinite(e20[i - 3])
      ? Math.abs(e20[i - 3] - vwap.vwap[i - 3])
      : NaN;
    const vwapContracting = !hasVwap || !Number.isFinite(prevVwapGap) || Math.abs(e20[i] - vw) <= prevVwapGap * 1.15;

    const magnetDist = Math.abs(b.c - e20[i]) / curAtr;
    const notExtended = magnetDist <= magnetAtrMult;
    const gapOk = i - lastSigBar >= minSignalGap;

    const bullSync = b.c > eTop && b.c > cTop && cloudBull;
    const bearSync = b.c < eBot && b.c < cBot && cloudBear;

    let sig = null;

    // ----------------------------------------------------------------- 1. 5m/15m Trap Setup (Part 3)
    // High priority: LTF fakeout across 10/20 -> exact rejection at 3x Cloud -> close back across 10/20
    if (enableTrap && gapOk && notExtended) {
      // Bull Trap -> SHORT (in bearish 3x cloud)
      if (cloudBear && s30[i] <= s30[i - 2] && strongBear && b.c < eBot && b.c < cBot) {
        let fakeoutIdx = -1;
        let trapHigh = -Infinity;
        let touchedCloud = false;
        for (let k = Math.max(warmup, i - 5); k < i; k++) {
          const bk = bars[k];
          const kCloudBot = Math.min(s30[k], s60[k]);
          const kCloudTop = Math.max(s30[k], s60[k]);
          const kETop = Math.max(e10[k], e20[k]);
          if (bk.c > kETop) fakeoutIdx = k;
          if (bk.h >= kCloudBot - 0.35 * curAtr && bk.c <= kCloudTop + 0.15 * curAtr) touchedCloud = true;
          if (bk.h > trapHigh) trapHigh = bk.h;
        }
        const hadCleanPrevTrend = bars[Math.max(0, i - 6)].c < Math.max(e10[Math.max(0, i - 6)], e20[Math.max(0, i - 6)]);
        if (fakeoutIdx >= 0 && touchedCloud && hadCleanPrevTrend && (!hasVwap || b.c <= vw + 0.25 * curAtr)) {
          const entry = b.c;
          const rawSl = Math.max(b.h, trapHigh) + 0.15 * curAtr;
          const risk = clampRisk(rawSl - entry, curAtr, tick);
          const sl = entry + risk;
          const ctc = entry - risk;
          const tp = entry - rrTarget * risk;
          sig = {
            kind: "TRAP",
            badge: "SELL · TRAP",
            title: "SELL · 10/20 Trap Setup (Bull Trap)",
            dir: -1,
            i,
            t: b.t,
            entry,
            sl,
            ctc,
            tp,
            risk,
            rr: rrTarget,
            color: COL_TRAP_S,
            reasons: [
              `Fakeout closed above 10/20 EMA (${i - fakeoutIdx} bar${i - fakeoutIdx > 1 ? "s" : ""} ago), then rejected at bearish 3x Cloud`,
              `Closed back below 10/20 EMA (body ${Math.round(bodyRatio * 100)}%) — trapping single-TF buyers`,
              `Magnet dist: ${magnetDist.toFixed(2)} ATR` + (hasVwap ? ` | VWAP: ${fmtSigned(vwapPct, 2)}%` : ""),
            ],
          };
        }
      }

      // Bear Trap -> LONG (in bullish 3x cloud)
      if (!sig && cloudBull && s30[i] >= s30[i - 2] && strongBull && b.c > eTop && b.c > cTop) {
        let fakeoutIdx = -1;
        let trapLow = Infinity;
        let touchedCloud = false;
        for (let k = Math.max(warmup, i - 5); k < i; k++) {
          const bk = bars[k];
          const kCloudBot = Math.min(s30[k], s60[k]);
          const kCloudTop = Math.max(s30[k], s60[k]);
          const kEBot = Math.min(e10[k], e20[k]);
          if (bk.c < kEBot) fakeoutIdx = k;
          if (bk.l <= kCloudTop + 0.35 * curAtr && bk.c >= kCloudBot - 0.15 * curAtr) touchedCloud = true;
          if (bk.l < trapLow) trapLow = bk.l;
        }
        const hadCleanPrevTrend = bars[Math.max(0, i - 6)].c > Math.min(e10[Math.max(0, i - 6)], e20[Math.max(0, i - 6)]);
        if (fakeoutIdx >= 0 && touchedCloud && hadCleanPrevTrend && (!hasVwap || b.c >= vw - 0.25 * curAtr)) {
          const entry = b.c;
          const rawSl = Math.min(b.l, trapLow) - 0.15 * curAtr;
          const risk = clampRisk(entry - rawSl, curAtr, tick);
          const sl = entry - risk;
          const ctc = entry + risk;
          const tp = entry + rrTarget * risk;
          sig = {
            kind: "TRAP",
            badge: "BUY · TRAP",
            title: "BUY · 10/20 Trap Setup (Bear Trap)",
            dir: 1,
            i,
            t: b.t,
            entry,
            sl,
            ctc,
            tp,
            risk,
            rr: rrTarget,
            color: COL_TRAP_L,
            reasons: [
              `Fakeout closed below 10/20 EMA (${i - fakeoutIdx} bar${i - fakeoutIdx > 1 ? "s" : ""} ago), then bounced off bullish 3x Cloud`,
              `Closed back above 10/20 EMA (body ${Math.round(bodyRatio * 100)}%) — trapping single-TF sellers`,
              `Magnet dist: ${magnetDist.toFixed(2)} ATR` + (hasVwap ? ` | VWAP: ${fmtSigned(vwapPct, 2)}%` : ""),
            ],
          };
        }
      }
    }

    // ----------------------------------------------------------------- 2. Cluster Expansion (Parts 1 & 2)
    // Complete Proper Cluster (10/20 + 3x Cloud coiled & contracting) -> Cup slope + strong breakout
    if (!sig && enableCluster && gapOk && notExtended) {
      let minSp = Infinity, prevClusterCount = 0;
      let rangeHi = -Infinity, rangeLo = Infinity;
      let priorSpSum = 0, priorSpN = 0;
      let recentSpSum = 0, recentSpN = 0;
      let insideNeutral = 0;

      for (let k = i - clusterLookback; k < i; k++) {
        const spk = spread[k];
        const ak = atrArr[k];
        if (!Number.isFinite(spk) || !(ak > 0)) continue;
        const ratio = spk / ak;
        if (ratio < minSp) minSp = ratio;
        if (ratio <= clusterAtrMult) prevClusterCount++;
        if (bars[k].h > rangeHi) rangeHi = bars[k].h;
        if (bars[k].l < rangeLo) rangeLo = bars[k].l;
        if (bars[k].c <= Math.max(e10[k], e20[k]) + 0.15 * ak && bars[k].c >= Math.min(e10[k], e20[k]) - 0.15 * ak) {
          insideNeutral++;
        }
        recentSpSum += spk; recentSpN++;
      }
      for (let k = Math.max(warmup - 4, i - clusterLookback * 2); k < i - clusterLookback; k++) {
        if (Number.isFinite(spread[k])) { priorSpSum += spread[k]; priorSpN++; }
      }

      const avgRecentSp = recentSpN ? recentSpSum / recentSpN : Infinity;
      const avgPriorSp = priorSpN ? priorSpSum / priorSpN : avgRecentSp;
      const wasContracting = avgRecentSp <= avgPriorSp * 1.05;
      const hasCompleteCluster = prevClusterCount >= Math.max(2, Math.floor(clusterLookback / 2)) && minSp <= clusterAtrMult;

      // Cup formation: EMAs curving into the breakout direction
      const bullCup = e10[i] > e10[i - 1] && e20[i] >= e20[i - 1] && e10[i] >= e20[i] - 0.05 * curAtr;
      const bearCup = e10[i] < e10[i - 1] && e20[i] <= e20[i - 1] && e10[i] <= e20[i] + 0.05 * curAtr;

      // Classify sub-type: Continuation vs Reversal vs Neutral
      const cloudBefore = s30[Math.max(0, i - clusterLookback - 2)] > s60[Math.max(0, i - clusterLookback - 2)] ? 1 : -1;

      if (hasCompleteCluster && wasContracting && bullSync && bullCup && strongBull && b.c > rangeHi && (!hasVwap || (b.c > vw && vwapContracting))) {
        const subType = insideNeutral >= Math.ceil(clusterLookback * 0.5)
          ? "Neutral Cluster Breakout"
          : cloudBefore < 0
            ? "Reversal Cluster"
            : "Trend Continuation Cluster";
        const entry = b.c;
        const rawSl = Math.min(b.l, e20[i], rangeLo) - 0.12 * curAtr;
        const risk = clampRisk(entry - rawSl, curAtr, tick);
        const sl = entry - risk;
        const ctc = entry + risk;
        const tp = entry + rrTarget * risk;
        sig = {
          kind: "CLUSTER",
          badge: "BUY · CL",
          title: `BUY · ${subType}`,
          dir: 1,
          i,
          t: b.t,
          entry,
          sl,
          ctc,
          tp,
          risk,
          rr: rrTarget,
          color: COL_LONG,
          reasons: [
            `Low->High volatility shift: 10/20 + 3x Cloud coiled (${minSp.toFixed(2)} ATR, contracting)`,
            `Bullish sync + upward Cup slope + clean close above cluster high (${fmtPx(rangeHi, dec)})`,
            `Candle body ${Math.round(bodyRatio * 100)}%` + (hasVwap ? ` | Above VWAP (${fmtSigned(vwapPct, 2)}%, gap ${vwapGapAtr.toFixed(2)} ATR)` : ""),
          ],
        };
      } else if (hasCompleteCluster && wasContracting && bearSync && bearCup && strongBear && b.c < rangeLo && (!hasVwap || (b.c < vw && vwapContracting))) {
        const subType = insideNeutral >= Math.ceil(clusterLookback * 0.5)
          ? "Neutral Cluster Breakdown"
          : cloudBefore > 0
            ? "Reversal Cluster"
            : "Trend Continuation Cluster";
        const entry = b.c;
        const rawSl = Math.max(b.h, e20[i], rangeHi) + 0.12 * curAtr;
        const risk = clampRisk(rawSl - entry, curAtr, tick);
        const sl = entry + risk;
        const ctc = entry - risk;
        const tp = entry - rrTarget * risk;
        sig = {
          kind: "CLUSTER",
          badge: "SELL · CL",
          title: `SELL · ${subType}`,
          dir: -1,
          i,
          t: b.t,
          entry,
          sl,
          ctc,
          tp,
          risk,
          rr: rrTarget,
          color: COL_SHORT,
          reasons: [
            `Low->High volatility shift: 10/20 + 3x Cloud coiled (${minSp.toFixed(2)} ATR, contracting)`,
            `Bearish sync + downward Cup slope + clean close below cluster low (${fmtPx(rangeLo, dec)})`,
            `Candle body ${Math.round(bodyRatio * 100)}%` + (hasVwap ? ` | Below VWAP (${fmtSigned(vwapPct, 2)}%, gap ${vwapGapAtr.toFixed(2)} ATR)` : ""),
          ],
        };
      }
    }

    // ----------------------------------------------------------------- 3. 20 EMA / VWAP Pullback Re-Entry (Part 1)
    if (!sig && enablePullback && gapOk && notExtended) {
      // Bullish pullback to 20 EMA or VWAP in synced uptrend
      if (bullSync && e10[i] > e20[i] && e20[i] >= e20[i - 2] && isBull && upperWick / range <= 0.35 && (bodyRatio >= 0.38 || lowerWick / range >= 0.42)) {
        const prev = bars[i - 1];
        const touched20 = (b.l <= e20[i] + 0.18 * curAtr || prev.l <= e20[i - 1] + 0.18 * curAtr)
          && b.c > e10[i] && prev.c >= cBot;
        const touchedVwap = hasVwap && (b.l <= vw + 0.18 * curAtr || prev.l <= vwap.vwap[i - 1] + 0.18 * curAtr)
          && b.c > e20[i] && b.c > vw;
        // Require prior move above 10 EMA so this is a real pullback, not chop
        let hadPriorRun = false;
        for (let k = Math.max(warmup, i - 8); k <= i - 2; k++) {
          if (bars[k].c > e10[k] + 0.35 * curAtr) { hadPriorRun = true; break; }
        }
        if (hadPriorRun && (touched20 || touchedVwap) && (!hasVwap || b.c > vw)) {
          const srcLabel = touchedVwap && !touched20 ? "VWAP" : touched20 && touchedVwap ? "20 EMA + VWAP" : "20 EMA";
          const entry = b.c;
          const rawSl = Math.min(b.l, prev.l, e20[i]) - 0.12 * curAtr;
          const risk = clampRisk(entry - rawSl, curAtr, tick);
          const sl = entry - risk;
          const ctc = entry + risk;
          const tp = entry + rrTarget * risk;
          sig = {
            kind: "PULLBACK",
            badge: "BUY · PB",
            title: `BUY · ${srcLabel} Re-Entry`,
            dir: 1,
            i,
            t: b.t,
            entry,
            sl,
            ctc,
            tp,
            risk,
            rr: rrTarget,
            color: COL_LONG,
            reasons: [
              `Synced uptrend (10 > 20 EMA above green 3x Cloud) — pulled back to ${srcLabel}`,
              `Bullish rejection/close reclaimed above 10/20 EMA without breaking 3x Cloud`,
              `Magnet dist: ${magnetDist.toFixed(2)} ATR` + (hasVwap ? ` | VWAP: ${fmtSigned(vwapPct, 2)}%` : ""),
            ],
          };
        }
      }

      // Bearish pullback to 20 EMA or VWAP in synced downtrend
      if (!sig && bearSync && e10[i] < e20[i] && e20[i] <= e20[i - 2] && isBear && lowerWick / range <= 0.35 && (bodyRatio >= 0.38 || upperWick / range >= 0.42)) {
        const prev = bars[i - 1];
        const touched20 = (b.h >= e20[i] - 0.18 * curAtr || prev.h >= e20[i - 1] - 0.18 * curAtr)
          && b.c < e10[i] && prev.c <= cTop;
        const touchedVwap = hasVwap && (b.h >= vw - 0.18 * curAtr || prev.h >= vwap.vwap[i - 1] - 0.18 * curAtr)
          && b.c < e20[i] && b.c < vw;
        let hadPriorRun = false;
        for (let k = Math.max(warmup, i - 8); k <= i - 2; k++) {
          if (bars[k].c < e10[k] - 0.35 * curAtr) { hadPriorRun = true; break; }
        }
        if (hadPriorRun && (touched20 || touchedVwap) && (!hasVwap || b.c < vw)) {
          const srcLabel = touchedVwap && !touched20 ? "VWAP" : touched20 && touchedVwap ? "20 EMA + VWAP" : "20 EMA";
          const entry = b.c;
          const rawSl = Math.max(b.h, prev.h, e20[i]) + 0.12 * curAtr;
          const risk = clampRisk(rawSl - entry, curAtr, tick);
          const sl = entry + risk;
          const ctc = entry - risk;
          const tp = entry - rrTarget * risk;
          sig = {
            kind: "PULLBACK",
            badge: "SELL · PB",
            title: `SELL · ${srcLabel} Re-Entry`,
            dir: -1,
            i,
            t: b.t,
            entry,
            sl,
            ctc,
            tp,
            risk,
            rr: rrTarget,
            color: COL_SHORT,
            reasons: [
              `Synced downtrend (10 < 20 EMA below red 3x Cloud) — pulled back to ${srcLabel}`,
              `Bearish rejection/close reclaimed below 10/20 EMA without breaking 3x Cloud`,
              `Magnet dist: ${magnetDist.toFixed(2)} ATR` + (hasVwap ? ` | VWAP: ${fmtSigned(vwapPct, 2)}%` : ""),
            ],
          };
        }
      }
    }

    // ----------------------------------------------------------------- 4. Trend Fading Reversal (Part 3)
    // Strong impulse -> sideways exhaustion (High -> Low shift) -> break of exhaustion swing targeting origin
    if (!sig && enableFade && gapOk && i >= 26) {
      const exhLen = 6;
      const impLen = 14;
      let exhHi = -Infinity, exhLo = Infinity;
      for (let k = i - exhLen; k < i; k++) {
        if (bars[k].h > exhHi) exhHi = bars[k].h;
        if (bars[k].l < exhLo) exhLo = bars[k].l;
      }
      const exhRange = exhHi - exhLo;

      if (exhRange > 0 && exhRange <= 2.1 * curAtr) {
        let impHi = -Infinity, impLo = Infinity;
        for (let k = i - exhLen - impLen; k < i - exhLen; k++) {
          if (bars[k].h > impHi) impHi = bars[k].h;
          if (bars[k].l < impLo) impLo = bars[k].l;
        }

        // Uptrend Fade -> SHORT: strong rally from impLo -> sideways exhaustion near high -> breakdown < exhLo & EMA 10
        const upImpulse = exhHi - impLo;
        const emaFlattened = Math.abs(e10[i - 1] - e10[i - 3]) <= 0.6 * curAtr || Math.abs(e10[i - 1] - e20[i - 1]) <= 0.9 * curAtr;
        if (upImpulse >= 3.2 * curAtr && strongBear && b.c < exhLo && b.c < e10[i] && emaFlattened && lastSigDir !== -1) {
          const entry = b.c;
          const rawSl = exhHi + 0.15 * curAtr;
          const risk = clampRisk(rawSl - entry, curAtr, tick);
          const sl = entry + risk;
          const ctc = entry - risk;
          const tp = impLo; // 100% unwind to impulse origin
          const fadeRR = risk > 0 ? Math.max(0, (entry - tp) / risk) : 0;
          if (fadeRR >= 1.5) {
            sig = {
              kind: "FADE",
              badge: "SELL · FADE",
              title: "SELL · Trend Fading Reversal",
              dir: -1,
              i,
              t: b.t,
              entry,
              sl,
              ctc,
              tp,
              risk,
              rr: fadeRR,
              color: COL_FADE_S,
              reasons: [
                `Strong rally (+${(upImpulse / curAtr).toFixed(1)} ATR from ${fmtPx(impLo, dec)}) stalled into sideways exhaustion (${(exhRange / curAtr).toFixed(1)} ATR)`,
                `High->Low shift broke exhaustion swing low (${fmtPx(exhLo, dec)}) & closed below 10/20 EMA`,
                `100% Trend-Origin Target: ${fmtPx(tp, dec)} (${fadeRR.toFixed(1)}R)`,
              ],
            };
          }
        }

        // Downtrend Fade -> LONG: strong selloff from impHi -> sideways exhaustion near low -> breakout > exhHi & EMA 10
        const dnImpulse = impHi - exhLo;
        if (!sig && dnImpulse >= 3.2 * curAtr && strongBull && b.c > exhHi && b.c > e10[i] && emaFlattened && lastSigDir !== 1) {
          const entry = b.c;
          const rawSl = exhLo - 0.15 * curAtr;
          const risk = clampRisk(entry - rawSl, curAtr, tick);
          const sl = entry - risk;
          const ctc = entry + risk;
          const tp = impHi; // 100% unwind to impulse origin
          const fadeRR = risk > 0 ? Math.max(0, (tp - entry) / risk) : 0;
          if (fadeRR >= 1.5) {
            sig = {
              kind: "FADE",
              badge: "BUY · FADE",
              title: "BUY · Trend Fading Reversal",
              dir: 1,
              i,
              t: b.t,
              entry,
              sl,
              ctc,
              tp,
              risk,
              rr: fadeRR,
              color: COL_FADE_L,
              reasons: [
                `Strong selloff (-${(dnImpulse / curAtr).toFixed(1)} ATR from ${fmtPx(impHi, dec)}) stalled into sideways exhaustion (${(exhRange / curAtr).toFixed(1)} ATR)`,
                `High->Low shift broke exhaustion swing high (${fmtPx(exhHi, dec)}) & closed above 10/20 EMA`,
                `100% Trend-Origin Target: ${fmtPx(tp, dec)} (${fadeRR.toFixed(1)}R)`,
              ],
            };
          }
        }
      }
    }

    if (sig) {
      if (tick > 0) {
        const snap = (v) => Math.round(v / tick) * tick;
        sig.sl = snap(sig.sl);
        sig.ctc = snap(sig.ctc);
        sig.tp = snap(sig.tp);
        sig.risk = Math.abs(sig.entry - sig.sl);
      }
      sig.tooltip = formatTooltip(sig, dec);
      signals.push(sig);
      lastSigBar = i;
      lastSigDir = sig.dir;
    }
  }

  const result = { series, atrArr, signals };
  rememberCloud(bars, inputs, tick, symbol, result, inner);
  return readout(bars, inputs, result);
}

function readout(bars, inputs, { series, atrArr, signals }) {
  const { e10, e20, s30, s60 } = series;
  const n = bars.length, clusterLookback = inputs.clusterLookback ?? 6;
  const clusterAtrMult = inputs.clusterAtrMult ?? 1.15;
  const width = i => Math.max(e10[i], e20[i], s30[i], s60[i]) - Math.min(e10[i], e20[i], s30[i], s60[i]);
  const last = bars[n - 1];
  const lastAtr = atrArr[n - 1];
  const lastSp = width(n - 1);
  const prevSp = width(Math.max(0, n - 1 - clusterLookback));
  const cTop = Math.max(s30[n - 1], s60[n - 1]);
  const cBot = Math.min(s30[n - 1], s60[n - 1]);
  const eTop = Math.max(e10[n - 1], e20[n - 1]);
  const eBot = Math.min(e10[n - 1], e20[n - 1]);

  let sync = "Wait (Out of Sync)";
  if (last.c > eTop && last.c > cTop && s30[n - 1] > s60[n - 1]) sync = "Bullish Sync";
  else if (last.c < eBot && last.c < cBot && s30[n - 1] < s60[n - 1]) sync = "Bearish Sync";

  let regime = "Normal";
  if (Number.isFinite(lastAtr) && lastAtr > 0 && Number.isFinite(lastSp)) {
    const spAtr = lastSp / lastAtr;
    if (spAtr <= clusterAtrMult) regime = "Proper Cluster (Coiled)";
    else if (Number.isFinite(prevSp) && lastSp < prevSp * 0.92) regime = "High -> Low (No Trade)";
    else if (Number.isFinite(prevSp) && lastSp > prevSp * 1.12) regime = "Low -> High (Expanding)";
  }
  const magnetAtr = Number.isFinite(lastAtr) && lastAtr > 0 && Number.isFinite(e20[n - 1])
    ? Math.abs(last.c - e20[n - 1]) / lastAtr
    : NaN;

  return { series, atrArr, signals, state: { sync, regime, magnetAtr } };
}

function clampRisk(raw, curAtr, tick) {
  const minR = Math.max(tick * 2, 0.5 * curAtr);
  const maxR = Math.max(minR, 2.2 * curAtr);
  if (!Number.isFinite(raw) || raw <= 0) return curAtr;
  return Math.max(minR, Math.min(maxR, raw));
}

function formatTooltip(sig, dec) {
  const sign = sig.dir > 0 ? "+" : "-";
  const slDiff = sig.dir > 0 ? -(sig.entry - sig.sl) : (sig.sl - sig.entry);
  const tpDiff = sig.dir > 0 ? (sig.tp - sig.entry) : -(sig.entry - sig.tp);
  const rrTxt = sig.kind === "FADE" ? `Origin (${sig.rr.toFixed(1)}R)` : `1:${sig.rr.toFixed(0)} Target`;
  const lines = [
    `${sig.title}  [CLOUD V 1.0]`,
    `Entry: ${fmtPx(sig.entry, dec)}  |  SL: ${fmtPx(sig.sl, dec)} (${fmtSigned(slDiff, dec)})`,
    `CTC @ ${fmtPx(sig.ctc, dec)} (${sign}1R)  |  ${rrTxt}: ${fmtPx(sig.tp, dec)} (${fmtSigned(tpDiff, dec)})`,
    ...sig.reasons.map((r) => `• ${r}`),
  ];
  return lines.join("\n");
}

export const cloudV1 = {
  id: "cloudv1",
  title: "CLOUD V 1.0",
  group: "Moving Averages",
  position: "overlay",
  needs: ["bars"],
  titleInputs: ["ema10Period", "ema20Period", "cloudFastPeriod", "cloudSlowPeriod"],
  description: "All-in-one 10/20 Strategy indicator (no OI/VIX): 10/20 EMAs, 3x HTF Cloud, VWAP, Volatility Cluster, Trap, Pullback & Trend-Fade entry marks with hover reasoning.",
  inputs: [
    // EMAs & Cloud (same defaults as Cloud 10/20, with bold 20 EMA)
    inp.num("ema10Period", "EMA 10 Length", 10, { min: 1, max: 500, step: 1, group: "EMAs" }),
    inp.num("ema20Period", "EMA 20 Length", 20, { min: 1, max: 500, step: 1, group: "EMAs" }),
    inp.color("ema10Color", "theme:line1", "EMA 10 Color", "EMAs"),
    inp.color("ema20Color", "theme:line2", "EMA 20 Color", "EMAs"),
    inp.bool("showEmas", "Show EMA 10 / 20", true, "EMAs"),

    inp.num("cloudFastPeriod", "Cloud Fast EMA (3x)", 30, { min: 1, max: 500, step: 1, group: "Cloud" }),
    inp.num("cloudSlowPeriod", "Cloud Slow EMA (3x)", 60, { min: 1, max: 500, step: 1, group: "Cloud" }),
    inp.num("smoothPeriod", "Cloud Smoothing EMA", 2, { min: 1, max: 50, step: 1, group: "Cloud" }),
    inp.color("cloudLineColor", "theme:muted", "Cloud Line Color", "Cloud"),
    inp.color("bullColor", "theme:up", "Bullish Cloud Color", "Cloud"),
    inp.color("bearColor", "theme:down", "Bearish Cloud Color", "Cloud"),
    inp.num("cloudOpacity", "Cloud Opacity %", 20, { min: 0, max: 100, step: 1, group: "Cloud" }),
    inp.bool("showCloud", "Show Cloud Fill", true, "Cloud"),
    inp.bool("showCloudLines", "Show Cloud Border Lines", false, "Cloud"),

    inp.bool("showVwap", "Show Session VWAP", true, "VWAP"),
    inp.bool("useVwapFilter", "Use VWAP Alignment Filter", true, "VWAP"),
    inp.select("vwapAnchor", "VWAP Anchor", "Session", ["Session", "Week", "Month"], "VWAP"),
    inp.color("vwapColor", "theme:line8", "VWAP Color", "VWAP"),
    inp.num("vwapOpacity", "VWAP Opacity %", 80, { min: 0, max: 100, step: 1, group: "VWAP" }),

    // Entry Setups
    inp.bool("showSignals", "Show Entry Marks", true, "Signals"),
    inp.bool("showLabels", "Show Setup Badges", true, "Signals"),
    inp.bool("enableCluster", "1. Cluster Expansion (Low->High)", true, "Signals"),
    inp.bool("enableTrap", "2. 5m/15m Trap Setup", true, "Signals"),
    inp.bool("enablePullback", "3. 20 EMA / VWAP Pullback", true, "Signals"),
    inp.bool("enableFade", "4. Trend Fading Reversal", true, "Signals"),
    inp.num("maxSignals", "Max Recent Marks", 40, { min: 1, max: 200, step: 1, group: "Signals" }),

    // Tuning
    inp.num("atrPeriod", "ATR Period", 14, { min: 2, max: 100, step: 1, group: "Filters" }),
    inp.num("clusterLookback", "Cluster Lookback Bars", 6, { min: 3, max: 20, step: 1, group: "Filters" }),
    inp.num("clusterAtrMult", "Max Cluster Spread (ATR)", 1.15, { min: 0.2, max: 3.0, step: 0.05, group: "Filters" }),
    inp.num("magnetAtrMult", "Max Magnet Distance (ATR)", 2.0, { min: 0.5, max: 5.0, step: 0.1, group: "Filters" }),
    inp.num("minBodyRatio", "Min Breakout Candle Body", 0.42, { min: 0.1, max: 0.9, step: 0.02, group: "Filters" }),
    inp.num("minSignalGap", "Min Bars Between Marks", 8, { min: 1, max: 50, step: 1, group: "Filters" }),
    inp.num("rrTarget", "Target R:R Multiple", 3.0, { min: 1.5, max: 6.0, step: 0.5, group: "Filters" }),

    // Display
    inp.bool("showReadout", "Show Live Regime Box", true, "Display"),
    { ...inp.width(1, "EMA 10 Width"), group: "Display" },
    { ...inp.smooth(false), group: "Display" },
    { ...inp.source(), group: "Display" },
  ],
  compute({ bars, inputs, tick, symbol }) {
    if (!bars.length) return emptyResult();
    const r = emptyResult();
    const { series, atrArr, signals, state } = scanCloudV1(bars, inputs, tick, symbol);
    const { e10, e20, s30, s60, vwap } = series;
    const sm = { smooth: inputs.smooth };

    if (inputs.showEmas) {
      r.plots.push(line("e10", "EMA 10", e10, inputs.ema10Color, inputs.width, sm));
      // 20 EMA is intentionally bolder than 10 EMA per MS Trades setup
      r.plots.push(line("e20", "EMA 20", e20, inputs.ema20Color, Math.min(10, inputs.width + 1), sm));
    }

    if (inputs.showCloud || inputs.showCloudLines) {
      const cloudOpts = { ...sm, visible: inputs.showCloudLines, priceLabel: false };
      r.plots.push(line("s30", "Cloud Fast (3x 10)", s30, inputs.cloudLineColor, inputs.width, cloudOpts));
      r.plots.push(line("s60", "Cloud Slow (3x 20)", s60, inputs.cloudLineColor, inputs.width, cloudOpts));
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
    }

    if (inputs.showSignals && signals.length) {
      const shown = signals.slice(-(inputs.maxSignals ?? 40));
      for (const s of shown) {
        const b = bars[s.i];
        const a = Number.isFinite(atrArr[s.i]) && atrArr[s.i] > 0 ? atrArr[s.i] : Math.max(b.h - b.l, tick * 4);
        const arrowPrice = s.dir > 0 ? b.l : b.h;
        r.shapes.push({
          kind: s.dir > 0 ? "triangle-up" : "triangle-down",
          i: s.i,
          t: s.t,
          price: arrowPrice,
          position: s.dir > 0 ? "below" : "above",
          color: s.color,
          size: 8,
          tooltip: s.tooltip,
          accent: s.color,
        });
        if (inputs.showLabels) {
          const labelPrice = s.dir > 0 ? b.l - a * 0.45 : b.h + a * 0.45;
          r.shapes.push({
            kind: "label",
            i: s.i,
            t: s.t,
            price: labelPrice,
            position: s.dir > 0 ? "below" : "above",
            text: s.badge,
            textSize: 10,
            textColor: "theme:bg",
            background: fade(s.color, 88),
            color: s.color,
            tooltip: s.tooltip,
            accent: s.color,
          });
        }
      }
    }

    if (inputs.showReadout) {
      const magTxt = Number.isFinite(state.magnetAtr)
        ? `${state.magnetAtr.toFixed(2)} ATR${state.magnetAtr > (inputs.magnetAtrMult ?? 2.0) ? " (Extended)" : ""}`
        : "—";
      r.table = {
        position: "top_right",
        rows: [
          ["CLOUD V 1.0", `${signals.length} marks`],
          ["Trend Sync", state.sync],
          ["Volatility", state.regime],
          ["Magnet (20 EMA)", magTxt],
        ],
      };
    }

    if (!r.plots.length && !r.shapes.length) r.status = "All CLOUD V 1.0 layers hidden";
    return r;
  },
};
