// CLOUD V 2.0 (Sandeep Cloud-Touch Retest + Orderflow & L3 Engine) & CLOUD T5 (Strict 15m CVD + 1H HTF)
// Keeps CLOUD V 1.0 untouched.
//
// CLOUD V 2.0 implements Sandeep's verified 2-year GC Cloud-Touch Retest playbook (PF 1.52-1.58, P>0 100%):
//   - Cloud-Touch Retest Trigger: Candle touches/emerges from 3x Cloud after prior impulse; Hammer or Strong Body (skips Dojis)
//   - Stop-Order Entry: Buy-Stop @ Trigger High + 1t / Sell-Stop @ Trigger Low - 1t (valid 2 bars; filters fakeouts like Dec 2 20:00)
//   - Tight Structural SL: Trigger Candle Low/High (1t buffer), skipping dead 1.2-1.8 ATR medium candles (prefers Tight <=1.2 ATR or Hammer)
//   - 1H HTF Trend Alignment: Strictly closed 1H EMA 20 > 50 / < 50 (accounted for 97% of 2-year profit)
//   - Real Orderflow Retest Drivers: CVD Absorption Divergence (PF 1.41), FP 3:1 Stacked Imb (PF 1.33), Initiative Delta >=15% (PF 1.20),
//     plus Rolling Volume Profile (LVN / HVN / POC / VA) & Delta-Flip Absorption diagnostics
//   - L3 Orderbook Guard & Magnet: Blocks opposing >=50-lot walls (PF 0.76), highlights L20 Magnet (OOS PF 1.54), warns on L20 Stop-Hunt traps
//   - Exit Blueprint: TP1 = Previous Impulse Swing High/Low close -> BE @ +1R -> 20-EMA / Cloud Trail (5R cap) + Fixed-$ MGC/GC Sizing
//
// CLOUD T5 preserves the exact 2-year verified T5 (Trap + Cluster + Strict 15m CVD + 1H HTF + L3) preset.

import { atr, ema } from "./lib/math.js";
import { fmtPx } from "./lib/cloud-price.js";
import { alpha } from "./lib/color.js";
import { fade } from "./tone.js";
import { emptyResult, inp, line } from "./lib/common.js";
import { cloud1020Series } from "./cloud-1020.js";
import { scanCloudV1 } from "./cloud-v1.js";
import { liveBook, liveHeatColumns, heatRange } from "./parity-live.js";

const COL_APLUS_L = "theme:up";
const COL_APLUS_S = "theme:down";
const COL_A_L = "theme:line1";
const COL_A_S = "theme:line2";
const COL_B_L = "theme:line5";
const COL_B_S = "theme:line6";
const COL_ARMED = "theme:warn";
const COL_BLOCKED = "theme:muted";

const CME_ROOT_RE = /^(M?(?:GC|NQ|ES|YM|RTY|SI|CL|NG|HG|ZB|ZN|ZF|ZT|6E|6J|6B|6A|6C|ZC|ZS|ZW))(?:[FGHJKMNQUVXZ]\d{1,2}|\.v\.\d+)?$/i;

const POINT_SPECS = [
  { re: /^MGC/i, mult: 10, label: "MGC", microMult: null, microLabel: null },
  { re: /^GC/i, mult: 100, label: "GC", microMult: 10, microLabel: "MGC" },
  { re: /^MNQ/i, mult: 2, label: "MNQ", microMult: null, microLabel: null },
  { re: /^NQ/i, mult: 20, label: "NQ", microMult: 2, microLabel: "MNQ" },
  { re: /^MES/i, mult: 5, label: "MES", microMult: null, microLabel: null },
  { re: /^ES/i, mult: 50, label: "ES", microMult: 5, microLabel: "MES" },
  { re: /^MYM/i, mult: 0.5, label: "MYM", microMult: null, microLabel: null },
  { re: /^YM/i, mult: 5, label: "YM", microMult: 0.5, microLabel: "MYM" },
  { re: /^MCL/i, mult: 100, label: "MCL", microMult: null, microLabel: null },
  { re: /^CL/i, mult: 1000, label: "CL", microMult: 100, microLabel: "MCL" },
];

const etHourFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hour12: false,
  hour: "2-digit",
  minute: "2-digit",
});
const etHourCache = new Map();

function getEtHour(ms) {
  const bucket = Math.floor(ms / 3600000);
  let hr = etHourCache.get(bucket);
  if (hr === undefined) {
    const parts = etHourFmt.formatToParts(new Date(bucket * 3600000));
    const hStr = parts.find((p) => p.type === "hour")?.value ?? "0";
    hr = parseInt(hStr, 10);
    if (hr === 24) hr = 0;
    if (etHourCache.size > 4096) etHourCache.clear();
    etHourCache.set(bucket, hr);
  }
  return hr;
}

function getEtClock(ms) {
  const parts = etHourFmt.formatToParts(new Date(ms));
  let h = parts.find((p) => p.type === "hour")?.value ?? "00";
  const m = parts.find((p) => p.type === "minute")?.value ?? "00";
  if (h === "24") h = "00";
  return `${h}:${m} ET`;
}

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

function snapTick(v, tick) {
  return tick > 0 ? Math.round(v / tick) * tick : v;
}

function inferTfSec(bars, chartTf) {
  if (Number.isFinite(chartTf) && chartTf > 0) return chartTf;
  if (bars.length < 2) return 300;
  const diffs = [];
  const start = Math.max(1, bars.length - 20);
  for (let i = start; i < bars.length; i++) {
    const d = Math.round((bars[i].t - bars[i - 1].t) / 1000);
    if (d > 0 && d <= 86400) diffs.push(d);
  }
  if (!diffs.length) return 300;
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)];
}

function isInHourWindow(hr, startHr, endHr) {
  if (startHr === endHr) return false;
  if (startHr < endHr) return hr >= startHr && hr < endHr;
  return hr >= startHr || hr < endHr;
}

export function resampleBars(bars, htfSec = 3600) {
  if (!bars.length) return [];
  const stepMs = htfSec * 1000;
  const out = [];
  let curBucket = -1;
  let cur = null;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const bucket = Math.floor(b.t / stepMs) * stepMs;
    if (bucket !== curBucket) {
      if (cur) out.push(cur);
      curBucket = bucket;
      cur = { t: bucket, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 0 };
    } else {
      if (b.h > cur.h) cur.h = b.h;
      if (b.l < cur.l) cur.l = b.l;
      cur.c = b.c;
      cur.v += b.v || 0;
    }
  }
  if (cur) out.push(cur);
  return out;
}

export function computeHtfTrendSeries(bars, { htfBars, chartTf, htfFastPeriod = 20, htfSlowPeriod = 50 } = {}) {
  const n = bars.length;
  const fastArr = new Float64Array(n).fill(NaN);
  const slowArr = new Float64Array(n).fill(NaN);
  const dirArr = new Int8Array(n);
  const tfSec = inferTfSec(bars, chartTf);
  const htfSec = tfSec < 3600 ? 3600 : tfSec;
  const barMs = tfSec * 1000;
  const htfMs = htfSec * 1000;

  let src = null;
  let sourceKind = "chart";
  if (tfSec < 3600) {
    if (Array.isArray(htfBars?.[3600]) && htfBars[3600].length >= 10) {
      src = htfBars[3600];
      sourceKind = "1H server";
    } else {
      src = resampleBars(bars, 3600);
      sourceKind = "1H resampled";
    }
  } else {
    src = bars;
    sourceKind = "chart";
  }

  if (!src.length) return { fast: fastArr, slow: slowArr, dir: dirArr, htfSec, sourceKind, htfCount: 0 };

  const closes = new Float64Array(src.length);
  for (let i = 0; i < src.length; i++) closes[i] = src[i].c;
  const eFast = ema(closes, htfFastPeriod);
  const eSlow = ema(closes, htfSlowPeriod);

  if (tfSec >= 3600) {
    for (let i = 0; i < n; i++) {
      fastArr[i] = eFast[i];
      slowArr[i] = eSlow[i];
      if (Number.isFinite(eFast[i]) && Number.isFinite(eSlow[i])) {
        dirArr[i] = eFast[i] > eSlow[i] ? 1 : eFast[i] < eSlow[i] ? -1 : 0;
      } else if (Number.isFinite(eFast[i])) {
        dirArr[i] = bars[i].c > eFast[i] ? 1 : bars[i].c < eFast[i] ? -1 : 0;
      }
    }
    return { fast: fastArr, slow: slowArr, dir: dirArr, htfSec, sourceKind, htfCount: src.length };
  }

  let k = -1;
  for (let i = 0; i < n; i++) {
    const closeTs = bars[i].t + barMs;
    while (k + 1 < src.length && src[k + 1].t + htfMs <= closeTs) k++;
    if (k < 0) continue;
    fastArr[i] = eFast[k];
    slowArr[i] = eSlow[k];
    if (Number.isFinite(eFast[k]) && Number.isFinite(eSlow[k])) {
      dirArr[i] = eFast[k] > eSlow[k] ? 1 : eFast[k] < eSlow[k] ? -1 : 0;
    } else if (Number.isFinite(eFast[k])) {
      dirArr[i] = src[k].c > eFast[k] ? 1 : src[k].c < eFast[k] ? -1 : 0;
    }
  }
  return { fast: fastArr, slow: slowArr, dir: dirArr, htfSec, sourceKind, htfCount: src.length };
}

export function computeRollingCvd(bars, windowMin = 15, chartTf) {
  const n = bars.length;
  const delta = new Float64Array(n).fill(NaN);
  const barDelta = new Float64Array(n).fill(NaN);
  const cumCvd = new Float64Array(n).fill(NaN);
  if (!n) return { delta, barDelta, cumCvd, hasFlow: false, windowBars: 1 };
  const tfSec = inferTfSec(bars, chartTf);
  const windowBars = Math.max(1, Math.round((windowMin * 60) / Math.max(1, tfSec)));
  let hasFlow = false;
  let running = 0;
  for (let i = 0; i < n; i++) {
    const bv = bars[i].bv;
    const sv = bars[i].sv;
    if (bars[i].flowCoverage !== "unavailable" && Number.isFinite(bv) && Number.isFinite(sv) && (bv > 0 || sv > 0)) {
      const d = bv - sv;
      barDelta[i] = d;
      running += d;
      cumCvd[i] = running;
      hasFlow = true;
    } else if (hasFlow) {
      cumCvd[i] = running;
    }
  }
  if (!hasFlow) return { delta, barDelta, cumCvd, hasFlow: false, windowBars };

  for (let i = 0; i < n; i++) {
    let sum = 0;
    let cnt = 0;
    const start = Math.max(0, i - windowBars + 1);
    for (let k = start; k <= i; k++) {
      if (Number.isFinite(barDelta[k])) { sum += barDelta[k]; cnt++; }
    }
    if (cnt > 0) delta[i] = sum;
  }
  return { delta, barDelta, cumCvd, hasFlow: true, windowBars };
}

export function analyzeFootprintBar(bar, dir, tick, { imbRatio = 3.0, imbMinVol = 8, stackedMin = 3 } = {}) {
  const fp = bar?.fp;
  if (!Array.isArray(fp) || !fp.length || bar.flowCoverage === "unavailable") {
    return { hasFp: false, maxBuyRun: 0, maxSellRun: 0, alignedRun: 0, oppRun: 0, stackedAligned: false, stackedOpp: false, pocPrice: NaN };
  }
  const rows = fp.slice().sort((a, b) => a[0] - b[0]);
  const byPt = new Map();
  let pocPt = rows[0][0], pocV = -1;
  for (const r of rows) {
    const pt = Number(r[0]), bidV = Number(r[1]) || 0, askV = Number(r[2]) || 0;
    if (!Number.isFinite(pt)) continue;
    byPt.set(pt, [bidV, askV]);
    if (bidV + askV > pocV) { pocV = bidV + askV; pocPt = pt; }
  }
  let maxBuyRun = 0, maxSellRun = 0, curBuy = 0, curSell = 0;
  for (const r of rows) {
    const pt = Number(r[0]), bidV = Number(r[1]) || 0, askV = Number(r[2]) || 0;
    const prev = byPt.get(pt - 1);
    const next = byPt.get(pt + 1);
    const buyImb = prev && askV >= imbMinVol && askV >= imbRatio * Math.max(1, prev[0]);
    const sellImb = next && bidV >= imbMinVol && bidV >= imbRatio * Math.max(1, next[1]);
    if (buyImb) { curBuy++; if (curBuy > maxBuyRun) maxBuyRun = curBuy; } else curBuy = 0;
    if (sellImb) { curSell++; if (curSell > maxSellRun) maxSellRun = curSell; } else curSell = 0;
  }
  const alignedRun = dir > 0 ? maxBuyRun : maxSellRun;
  const oppRun = dir > 0 ? maxSellRun : maxBuyRun;
  return {
    hasFp: true,
    maxBuyRun,
    maxSellRun,
    alignedRun,
    oppRun,
    stackedAligned: alignedRun >= stackedMin,
    stackedOpp: oppRun >= stackedMin,
    pocPrice: pocPt * tick,
  };
}

export function analyzeVolumeProfile(bars, idx, entryPx, retestPx, dir, tick, { lookback = 144, binTicks = 5, pocBlockTicks = 25 } = {}) {
  if (!(tick > 0) || idx < 12) return null;
  const start = Math.max(0, idx - lookback);
  const bins = new Map();
  let totalV = 0;
  let usedFp = false;

  for (let k = start; k < idx; k++) {
    const b = bars[k];
    if (Array.isArray(b.fp) && b.fp.length && b.flowCoverage !== "unavailable") {
      usedFp = true;
      for (const r of b.fp) {
        const pt = Number(r[0]);
        const v = (Number(r[1]) || 0) + (Number(r[2]) || 0);
        if (!Number.isFinite(pt) || !(v > 0)) continue;
        const key = Math.floor(pt / binTicks);
        bins.set(key, (bins.get(key) || 0) + v);
        totalV += v;
      }
    } else if (Number.isFinite(b.v) && b.v > 0) {
      const loKey = Math.floor(Math.round(b.l / tick) / binTicks);
      const hiKey = Math.floor(Math.round(b.h / tick) / binTicks);
      const span = Math.max(1, hiKey - loKey + 1);
      const per = b.v / span;
      for (let key = loKey; key <= hiKey; key++) bins.set(key, (bins.get(key) || 0) + per);
      totalV += b.v;
    }
  }
  if (bins.size < 6 || !(totalV > 0)) return null;

  const sorted = [...bins.entries()].sort((a, b) => a[0] - b[0]);
  let pocIdx = 0, pocV = -1;
  for (let k = 0; k < sorted.length; k++) {
    if (sorted[k][1] > pocV) { pocV = sorted[k][1]; pocIdx = k; }
  }
  const pocKey = sorted[pocIdx][0];

  let vaVol = pocV, loI = pocIdx, hiI = pocIdx;
  while (vaVol < totalV * 0.70 && (loI > 0 || hiI < sorted.length - 1)) {
    const leftV = loI > 0 ? sorted[loI - 1][1] : -1;
    const rightV = hiI < sorted.length - 1 ? sorted[hiI + 1][1] : -1;
    if (rightV >= leftV) { hiI++; vaVol += rightV; } else { loI--; vaVol += leftV; }
  }

  const valPrice = sorted[loI][0] * binTicks * tick;
  const vahPrice = (sorted[hiI][0] + 1) * binTicks * tick;
  const pocPrice = (pocKey + 0.5) * binTicks * tick;
  const avgBinV = totalV / sorted.length;

  const retKey = Math.floor(Math.round(retestPx / tick) / binTicks);
  const retV = bins.get(retKey) || 0;
  const volRatio = retV / Math.max(1e-9, avgBinV);

  const isLvn = volRatio < 0.50;
  const isHvn = volRatio > 1.50;
  const isNode = isLvn || isHvn;
  const edgeTol = Math.max(tick * binTicks * 3, (vahPrice - valPrice) * 0.04);
  const nearVal = Math.abs(retestPx - valPrice) <= edgeTol;
  const nearVah = Math.abs(retestPx - vahPrice) <= edgeTol;
  const nearPoc = Math.abs(retestPx - pocPrice) <= edgeTol;
  const vaTag = nearPoc ? "POC" : nearVal ? "VAL" : nearVah ? "VAH" : null;

  const pocDistPts = pocBlockTicks * tick;
  const intoPoc = (dir > 0 && pocPrice > entryPx && pocPrice - entryPx <= pocDistPts)
    || (dir < 0 && pocPrice < entryPx && entryPx - pocPrice <= pocDistPts);

  const nodeType = isLvn ? "LVN" : isHvn ? "HVN" : "MID";
  return { usedFp, pocPrice, valPrice, vahPrice, volRatio, isLvn, isHvn, isNode, nodeType, vaTag, intoPoc, retestPx };
}

export function analyzeRetestOrderflow(bars, i, dir, cvdInfo, { initDeltaPct = 15, cvdDivLookback = 10 } = {}) {
  const b = bars[i];
  const prev = bars[Math.max(0, i - 1)];
  const prev2 = bars[Math.max(0, i - 2)];
  const d0 = cvdInfo.barDelta[i];
  const d1 = cvdInfo.barDelta[Math.max(0, i - 1)];
  const hasDelta = Number.isFinite(d0);
  const hasPrevDelta = Number.isFinite(d1);

  const vol0 = Number.isFinite(b.bv) && Number.isFinite(b.sv) && (b.bv + b.sv) > 0 ? (b.bv + b.sv) : (b.v || 0);
  const deltaPct = hasDelta && vol0 > 0 ? (dir * d0 / vol0) * 100 : NaN;
  const initiativeDelta = Number.isFinite(deltaPct) && deltaPct >= initDeltaPct;
  const deltaFlipAbsorption = hasDelta && hasPrevDelta && (dir > 0 ? (d1 < 0 && d0 > 0) : (d1 > 0 && d0 < 0));
  const passiveBarAbsorption = hasDelta && (dir > 0 ? (d0 < 0 && b.c > b.o) : (d0 > 0 && b.c < b.o));

  let cvdDiv = false;
  if (cvdInfo.hasFlow && i >= 6 && Number.isFinite(cvdInfo.cumCvd[i])) {
    const start = Math.max(0, i - cvdDivLookback);
    let minPxPrev = Infinity, minCvdPrev = Infinity;
    let maxPxPrev = -Infinity, maxCvdPrev = -Infinity;
    for (let k = start; k < i - 2; k++) {
      if (bars[k].l < minPxPrev) minPxPrev = bars[k].l;
      if (bars[k].h > maxPxPrev) maxPxPrev = bars[k].h;
      if (Number.isFinite(cvdInfo.cumCvd[k])) {
        if (cvdInfo.cumCvd[k] < minCvdPrev) minCvdPrev = cvdInfo.cumCvd[k];
        if (cvdInfo.cumCvd[k] > maxCvdPrev) maxCvdPrev = cvdInfo.cumCvd[k];
      }
    }
    const c0 = cvdInfo.cumCvd[i], c1 = cvdInfo.cumCvd[i - 1], c2 = cvdInfo.cumCvd[i - 2];
    if (Number.isFinite(minCvdPrev) && Number.isFinite(c1) && Number.isFinite(c2)) {
      if (dir > 0) {
        cvdDiv = Math.min(b.l, prev.l, prev2.l) >= minPxPrev && Math.min(c0, c1, c2) < minCvdPrev;
      } else {
        cvdDiv = Math.max(b.h, prev.h, prev2.h) <= maxPxPrev && Math.max(c0, c1, c2) > maxCvdPrev;
      }
    }
  }

  return { hasDelta, d0, d1, deltaPct, initiativeDelta, deltaFlipAbsorption, passiveBarAbsorption, cvdDiv };
}

function barIndexAt(bars, t) {
  let a = 0, z = bars.length;
  while (a < z) {
    const m = (a + z) >> 1;
    if (bars[m].t <= t) a = m + 1; else z = m;
  }
  return a - 1;
}

function barSpan(bars, i) {
  if (i + 1 < bars.length) return Math.max(1, bars[i + 1].t - bars[i].t);
  return i > 0 ? Math.max(1, bars[i].t - bars[i - 1].t) : 60000;
}

function getHeatColumns(ctx, symbol, bars, lookback, chartTf) {
  if (Array.isArray(ctx.heat)) return ctx.heat;
  if (Array.isArray(ctx.heat?.cols)) return ctx.heat.cols;
  if (!bars.length || !symbol) return [];
  const tfms = Math.max(1000, inferTfSec(bars, chartTf) * 1000);
  const from = bars[Math.max(0, bars.length - Math.max(2, lookback))].t;
  const to = bars[bars.length - 1].t + tfms;
  const cached = heatRange(symbol, from, to, tfms, 15000);
  const cols = Array.isArray(cached?.value?.cols) ? cached.value.cols : [];
  const live = liveHeatColumns(symbol).filter((c) => c.t >= from);
  return cols.length ? cols : live;
}

function getLatestBook(ctx, symbol) {
  if (ctx.book && Array.isArray(ctx.book.bids)) return ctx.book;
  if (Array.isArray(ctx.book) && ctx.book.length) return ctx.book[ctx.book.length - 1];
  return symbol ? liveBook(symbol) : null;
}

export function analyzeOrderBook(snap, entryPrice, dir, tick, { whaleMinSize = 50, whaleBandTicks = 200, shallowBandTicks = 20 } = {}) {
  if (!snap || !(tick > 0)) return null;
  const bids = Array.isArray(snap.bids) ? snap.bids : Array.isArray(snap.b) ? snap.b : [];
  const asks = Array.isArray(snap.asks) ? snap.asks : Array.isArray(snap.a) ? snap.a : [];
  if (!bids.length && !asks.length) return null;

  let bestBid = -Infinity, bestAsk = Infinity;
  for (const r of bids) { const pt = Number(r[0]); if (Number.isFinite(pt) && pt > bestBid) bestBid = pt; }
  for (const r of asks) { const pt = Number(r[0]); if (Number.isFinite(pt) && pt < bestAsk) bestAsk = pt; }
  const refPt = Number.isFinite(bestBid) && Number.isFinite(bestAsk) && bestBid <= bestAsk
    ? (bestBid + bestAsk) / 2
    : Number.isFinite(entryPrice) ? entryPrice / tick : NaN;
  if (!Number.isFinite(refPt)) return null;

  let bid20 = 0, ask20 = 0;
  let bidMaxSz = 0, bidMaxPt = NaN, bidWhaleCount = 0, bidNearWhaleDist = Infinity;
  let askMaxSz = 0, askMaxPt = NaN, askWhaleCount = 0, askNearWhaleDist = Infinity;

  for (const r of bids) {
    const pt = Number(r[0]), sz = Number(r[1]);
    if (!Number.isFinite(pt) || !(sz > 0) || pt > refPt + 1) continue;
    const dist = Math.max(0, refPt - pt);
    if (dist <= shallowBandTicks) bid20 += sz;
    if (dist <= whaleBandTicks) {
      if (sz > bidMaxSz) { bidMaxSz = sz; bidMaxPt = pt; }
      if (sz >= whaleMinSize) {
        bidWhaleCount++;
        if (dist < bidNearWhaleDist) bidNearWhaleDist = dist;
      }
    }
  }
  for (const r of asks) {
    const pt = Number(r[0]), sz = Number(r[1]);
    if (!Number.isFinite(pt) || !(sz > 0) || pt < refPt - 1) continue;
    const dist = Math.max(0, pt - refPt);
    if (dist <= shallowBandTicks) ask20 += sz;
    if (dist <= whaleBandTicks) {
      if (sz > askMaxSz) { askMaxSz = sz; askMaxPt = pt; }
      if (sz >= whaleMinSize) {
        askWhaleCount++;
        if (dist < askNearWhaleDist) askNearWhaleDist = dist;
      }
    }
  }

  const oppMaxSz = dir > 0 ? askMaxSz : bidMaxSz;
  const oppMaxPrice = (dir > 0 ? askMaxPt : bidMaxPt) * tick;
  const oppWhaleCount = dir > 0 ? askWhaleCount : bidWhaleCount;
  const oppNearDist = dir > 0 ? askNearWhaleDist : bidNearWhaleDist;

  const supMaxSz = dir > 0 ? bidMaxSz : askMaxSz;
  const supMaxPrice = (dir > 0 ? bidMaxPt : askMaxPt) * tick;
  const supWhaleCount = dir > 0 ? bidWhaleCount : askWhaleCount;

  const hasOpposingWall = oppWhaleCount > 0;
  const hasSupportingWall = supWhaleCount > 0;
  const oppShallow = dir > 0 ? ask20 : bid20;
  const supShallow = dir > 0 ? bid20 : ask20;
  const magnetRatio = (bid20 + ask20) > 0 ? oppShallow / Math.max(1, supShallow) : NaN;
  const hasLiquidityMagnet = Number.isFinite(magnetRatio) && magnetRatio >= 1.10;
  const isStopHuntHeavySupport = Number.isFinite(magnetRatio) && magnetRatio < 0.85;

  return {
    bid20,
    ask20,
    bidMaxSz,
    bidMaxPrice: bidMaxPt * tick,
    askMaxSz,
    askMaxPrice: askMaxPt * tick,
    oppMaxSz,
    oppMaxPrice,
    oppWhaleCount,
    oppNearDist,
    supMaxSz,
    supMaxPrice,
    supWhaleCount,
    hasOpposingWall,
    hasSupportingWall,
    magnetRatio,
    hasLiquidityMagnet,
    isStopHuntHeavySupport,
  };
}

/**
 * Scan Sandeep's exact Cloud-Touch Retest candidates on closed bars:
 *   - Candle touches/emerges from 3x Cloud after prior impulse away from Cloud
 *   - Hammer/Rejection Wick OR Strong Body (auto-skips Dojis like Dec 2 11:35)
 *   - Stop-Order Entry above trigger candle High (Long) / below Low (Short), valid next 2 bars
 *   - Tight structural SL at trigger candle Low/High (1t buffer) & TP1 = Previous Impulse Swing High/Low close
 */
export function scanCloudRetestCandidates(bars, series, atrArr, inputs = {}, tick = 0.25) {
  const n = bars.length;
  const { e20, s30, s60, vwap } = series;
  const out = [];
  if (n < 30) return out;

  const minGap = inputs.minSignalGap ?? 4;
  const useStopEntry = inputs.requireStopTrigger !== false;
  const onlyTightOrHammer = inputs.onlyTightOrHammer !== false;
  const maxTightAtr = inputs.maxTightAtr ?? 1.2;
  const useVwapFilter = inputs.useVwapFilter === true;
  const dec = decimalsForTick(tick);

  const lastClosed = n - 2;
  let lastSigBar = -999;

  for (let i = 28; i <= lastClosed; i++) {
    if (i - lastSigBar < minGap) continue;
    const b = bars[i];
    const a = atrArr[i];
    if (!Number.isFinite(a) || !(a > 0) || !Number.isFinite(s60[i])) continue;

    const cTop = Math.max(s30[i], s60[i]);
    const cBot = Math.min(s30[i], s60[i]);
    const dir = s30[i] > s60[i] ? 1 : s30[i] < s60[i] ? -1 : 0;
    if (dir === 0) continue;

    const touchedCloud = dir > 0
      ? (b.l <= cTop + 0.25 * a && b.c > cTop && b.c > e20[i] - 0.10 * a && b.l >= cBot - 0.60 * a)
      : (b.h >= cBot - 0.25 * a && b.c < cBot && b.c < e20[i] + 0.10 * a && b.h <= cTop + 0.60 * a);
    if (!touchedCloud) continue;

    const vw = vwap?.vwap?.[i];
    if (useVwapFilter && Number.isFinite(vw) && ((dir > 0 && b.c < vw) || (dir < 0 && b.c > vw))) continue;

    const range = Math.max(b.h - b.l, tick);
    const bodyRatio = Math.abs(b.c - b.o) / range;
    const upperWick = b.h - Math.max(b.o, b.c);
    const lowerWick = Math.min(b.o, b.c) - b.l;
    const closePos = (b.c - b.l) / range;
    const candleAtr = range / a;

    // Skip Dojis (Sandeep rule: e.g. Dec 2 11:35)
    const isHammer = dir > 0
      ? (lowerWick / range >= 0.38 && closePos >= 0.58 && upperWick / range <= 0.30)
      : (upperWick / range >= 0.38 && closePos <= 0.42 && lowerWick / range <= 0.30);
    const isStrongBody = dir > 0
      ? (b.c > b.o && bodyRatio >= 0.42 && closePos >= 0.65)
      : (b.c < b.o && bodyRatio >= 0.42 && closePos <= 0.35);
    if (!isHammer && !isStrongBody) continue;

    if (onlyTightOrHammer && !isHammer && candleAtr > maxTightAtr) continue;

    // Prior impulse away from Cloud + Previous Swing High/Low close target (Sandeep TP1)
    let swingPx = dir > 0 ? -Infinity : Infinity;
    let hadPrior = false;
    for (let k = Math.max(0, i - 24); k < i - 1; k++) {
      const bk = bars[k];
      const kTop = Math.max(s30[k], s60[k]);
      const kBot = Math.min(s30[k], s60[k]);
      if (dir > 0) {
        if (bk.c > swingPx) swingPx = bk.c;
        if (bk.c > kTop + 0.60 * a) hadPrior = true;
      } else {
        if (bk.c < swingPx) swingPx = bk.c;
        if (bk.c < kBot - 0.60 * a) hadPrior = true;
      }
    }
    if (!hadPrior) continue;

    const triggerPx = snapTick(dir > 0 ? b.h + tick : b.l - tick, tick);
    const slPx = snapTick(dir > 0 ? b.l - tick : b.h + tick, tick);
    const risk = Math.abs(triggerPx - slPx);
    if (!(risk >= tick * 4)) continue;

    // Stop-order fill check over next 2 closed bars (or ARMED if i is the latest closed bar!)
    let fillIdx = -1;
    let fillPx = triggerPx;
    let armed = false;
    const isNewestClosed = i === lastClosed;

    if (useStopEntry) {
      let invalidated = false;
      for (let f = i + 1; f <= Math.min(i + 2, n - 1); f++) {
        const bf = bars[f];
        if ((dir > 0 && bf.l < b.l) || (dir < 0 && bf.h > b.h)) { invalidated = true; break; }
        if ((dir > 0 && bf.h >= triggerPx) || (dir < 0 && bf.l <= triggerPx)) {
          fillIdx = f;
          fillPx = snapTick(dir > 0 ? Math.max(bf.o, triggerPx) : Math.min(bf.o, triggerPx), tick);
          break;
        }
      }
      if (fillIdx < 0) {
        if (isNewestClosed && !invalidated) {
          armed = true; // Live actionable stop-order waiting to trigger!
        } else {
          continue; // Never triggered (like Dec 2 20:00!) — skip cleanly!
        }
      }
    }

    const entry = useStopEntry ? fillPx : b.c;
    const actualRisk = Math.max(tick * 2, Math.abs(entry - slPx));
    const ctc = snapTick(dir > 0 ? entry + actualRisk : entry - actualRisk, tick);
    const patLabel = isHammer ? "Hammer" : "Strong Close";
    const swingValid = Number.isFinite(swingPx) && (dir * (swingPx - entry) >= 0.8 * actualRisk);
    const tp1Swing = swingValid ? snapTick(swingPx, tick) : NaN;

    out.push({
      kind: "RETEST",
      dir,
      i,
      fillIdx: fillIdx >= 0 ? fillIdx : i,
      armed,
      t: b.t,
      entry,
      triggerPx,
      sl: slPx,
      ctc,
      tp1Swing,
      risk: actualRisk,
      candleAtr,
      pattern: isHammer ? "HAMMER" : "BODY",
      title: `${dir > 0 ? "BUY" : "SELL"} · Cloud Retest (${patLabel})`,
      reasons: [
        `Cloud-touch ${patLabel} (${candleAtr.toFixed(2)} ATR tight range) rejected 3x Cloud & closed cleanly outside`,
        armed
          ? `ARMED Stop-Entry: ${dir > 0 ? "Buy-Stop" : "Sell-Stop"} @ ${fmtPx(triggerPx, dec)} (valid next 2 bars; SL @ ${fmtPx(slPx, dec)})`
          : `Stop-Entry triggered @ ${fmtPx(entry, dec)} (bar +${Math.max(1, fillIdx - i)}) with tight candle SL @ ${fmtPx(slPx, dec)}`,
      ],
    });
    lastSigBar = i;
  }
  return out;
}

function formatSizingLine(symbol, riskPts, riskUsd) {
  if (!(riskPts > 0) || !(riskUsd > 0)) return null;
  const spec = POINT_SPECS.find((s) => s.re.test(String(symbol || "")));
  if (!spec) return null;
  const perStd = riskPts * spec.mult;
  const stdQty = Math.floor(riskUsd / perStd);
  if (spec.microMult) {
    const perMicro = riskPts * spec.microMult;
    const microQty = Math.max(0, Math.floor(riskUsd / perMicro));
    const stdStr = stdQty >= 1
      ? `${stdQty} ${spec.label} ($${Math.round(stdQty * perStd)})`
      : `0 ${spec.label} ($${Math.round(perStd)}/ct > $${riskUsd})`;
    return `Size ($${Math.round(riskUsd)} R): ${microQty} ${spec.microLabel} ($${Math.round(microQty * perMicro)}) | ${stdStr}`;
  }
  return `Size ($${Math.round(riskUsd)} R): ${stdQty} ${spec.label} ($${Math.round(Math.max(1, stdQty) * perStd)}/ct $${Math.round(perStd)})`;
}

function buildDriverTags({ sig, vpInfo, fpInfo, ofInfo, bookInfo, cvdAligned }) {
  const shortTags = [];
  const fullReasons = [];

  if (ofInfo?.cvdDiv) {
    shortTags.push("CVD-DIV");
    fullReasons.push("CVD Absorption Div (PF 1.41)");
  }
  if (fpInfo?.stackedAligned) {
    shortTags.push("STACK");
    fullReasons.push(`FP Stacked Imb (${fpInfo.alignedRun}t 3:1+)`);
  }
  if (ofInfo?.initiativeDelta && shortTags.length < 2) {
    shortTags.push("DELTA");
    fullReasons.push(`Initiative Delta (+${Math.round(ofInfo.deltaPct)}%)`);
  }
  if (ofInfo?.deltaFlipAbsorption && shortTags.length < 2) {
    shortTags.push("ABS");
    fullReasons.push("Delta-Flip Absorption");
  }
  if (vpInfo?.isLvn && shortTags.length < 2) {
    shortTags.push("LVN");
    fullReasons.push("VP LVN Rejection");
  } else if (vpInfo?.isHvn && shortTags.length < 2) {
    shortTags.push("HVN");
    fullReasons.push("VP HVN Defense");
  }
  if (bookInfo?.hasLiquidityMagnet && shortTags.length < 2) {
    shortTags.push("MAG");
    fullReasons.push(`L20 Magnet (${bookInfo.magnetRatio.toFixed(1)}x)`);
  }
  if (!shortTags.length && sig.pattern === "HAMMER") {
    shortTags.push("HMR");
    fullReasons.push("Cloud Hammer");
  } else if (!shortTags.length && cvdAligned === true) {
    shortTags.push("CVD");
    fullReasons.push("15m CVD Aligned");
  }
  return { shortTags: shortTags.slice(0, 2), fullReasons };
}

function gradeSignal(sig, { vpInfo, fpInfo, ofInfo, cvdAligned, bookInfo, drivers }) {
  if (sig.blocked) {
    const why = sig.blockReason === "STACK" ? "OPP-IMB" : sig.blockReason === "POC" ? "POC" : "WALL";
    return { grade: "BLK", color: COL_BLOCKED, badge: `✕ ${sig.dir > 0 ? "BUY" : "SELL"} · ${why}` };
  }
  if (sig.armed) {
    const tag = drivers.shortTags.length ? drivers.shortTags.join("+") : "RETEST";
    return { grade: "ARM", color: COL_ARMED, badge: `⏳ ${sig.dir > 0 ? "BUY" : "SELL"} STOP · ${tag}` };
  }

  let score = 0;
  if (ofInfo?.cvdDiv) score += 2;
  if (fpInfo?.stackedAligned) score += 1.5;
  if (ofInfo?.initiativeDelta) score += 1;
  if (ofInfo?.deltaFlipAbsorption) score += 0.5;
  if (sig.pattern === "HAMMER") score += 0.5;
  if (vpInfo?.isNode) score += 0.5;
  if (bookInfo?.hasLiquidityMagnet) score += 1;
  if (bookInfo?.hasSupportingWall) score += 1;
  if (cvdAligned === true) score += 0.5;

  let grade = "B";
  if (score >= 2.0) grade = "A+";
  else if (score >= 1.0) grade = "A";

  const color = grade === "A+"
    ? (sig.dir > 0 ? COL_APLUS_L : COL_APLUS_S)
    : grade === "A"
      ? (sig.dir > 0 ? COL_A_L : COL_A_S)
      : (sig.dir > 0 ? COL_B_L : COL_B_S);

  const fallbackKind = sig.kind === "RETEST" ? "RET" : sig.kind === "TRAP" ? "TRAP" : sig.kind === "CLUSTER" ? "CL" : sig.kind;
  const reasonTag = drivers.shortTags.length ? drivers.shortTags.join("+") : fallbackKind;
  const warn = (bookInfo?.hasOpposingWall || bookInfo?.isStopHuntHeavySupport || sig.oppFillStack) ? " ⚠" : "";
  const badge = `${sig.dir > 0 ? "BUY" : "SELL"} · ${reasonTag} [${grade}]${warn}`;
  return { grade, color, badge };
}

function formatV2Tooltip(sig, dec, tick, symbol, riskUsd, tagLabel = "CLOUD V 2.0") {
  const sign = sig.dir > 0 ? "+" : "-";
  const slDiff = sig.dir > 0 ? -(sig.entry - sig.sl) : (sig.sl - sig.entry);
  const capDiff = sig.dir > 0 ? (sig.tpCap - sig.entry) : -(sig.entry - sig.tpCap);
  const riskTicks = tick > 0 ? Math.round(sig.risk / tick) : 0;
  const statusTag = sig.blocked ? `BLOCKED: ${sig.blockLabel}` : sig.armed ? "ARMED STOP-ORDER" : `Grade ${sig.grade}`;
  const headlineWhy = sig.drivers.fullReasons.length ? ` — ${sig.drivers.fullReasons.slice(0, 3).join(" + ")}` : "";

  const tp1Txt = Number.isFinite(sig.tp1Swing)
    ? `TP1 Swing: ${fmtPx(sig.tp1Swing, dec)} (${(Math.abs(sig.tp1Swing - sig.entry) / Math.max(tick, sig.risk)).toFixed(1)}R) -> `
    : "";

  const lines = [
    `${sig.title}${headlineWhy} [${statusTag}]  [${tagLabel}]`,
    `${sig.armed ? "Stop Trigger" : "Entry"}: ${fmtPx(sig.entry, dec)}  |  SL: ${fmtPx(sig.sl, dec)} (${fmtSigned(slDiff, dec)}, ${riskTicks}t)`,
    `Exit Plan: ${tp1Txt}BE @ ${fmtPx(sig.ctc, dec)} (${sign}1R) -> 20-EMA/Cloud Trail | ${sig.rrCap}R Cap: ${fmtPx(sig.tpCap, dec)} (${fmtSigned(capDiff, dec)})`,
  ];
  const sizeLine = formatSizingLine(symbol, sig.risk, riskUsd);
  if (sizeLine) lines.push(sizeLine);
  lines.push(`• Orderflow / Absorption: ${sig.absorptionSummary}`);
  lines.push(`• Volume Profile (12h): ${sig.vpSummary}`);
  lines.push(`• Footprint & L3 Book: ${sig.fpBookSummary}`);
  if (sig.oppFillStack) lines.push(`• ⚠ Fill-Bar Warning: Opposing 3:1 Stacked Imbalance on breakout bar (exhaustion risk — like Dec 2 20:15)`);
  lines.push(`• Trend & Session: ${sig.filterSummary}`);
  for (const r of sig.reasons.slice(0, 2)) lines.push(`• ${r}`);
  return lines.join("\n");
}

export function scanCloudV2(bars, inputs = {}, { tick = 0.25, symbol = "", chartTf, htfBars, heat, book, tagLabel = "CLOUD V 2.0" } = {}) {
  const n = bars.length;
  const enableCloudRetest = inputs.enableCloudRetest !== false;
  const runV1Setups = inputs.enableTrap === true || inputs.enableCluster === true || inputs.enablePullback === true || inputs.enableFade === true;

  let series, atrArr;
  let baseState = { sync: "Warmup", regime: "Warmup", magnetAtr: NaN };
  let rawSignals = [];

  if (runV1Setups) {
    const v1 = scanCloudV1(bars, {
      ...inputs,
      enableTrap: inputs.enableTrap === true,
      enableCluster: inputs.enableCluster === true,
      enablePullback: inputs.enablePullback === true,
      enableFade: inputs.enableFade === true,
      rrTarget: inputs.rrCap ?? 5.0,
    }, tick, symbol);
    // V1 uses the same source, periods and anchor. Its setup flags affect signals only.
    ({ series, atrArr } = v1);
    baseState = v1.state;
    rawSignals = v1.signals.slice();
  } else {
    series = cloud1020Series(bars, inputs, symbol);
    atrArr = atr(bars, inputs.atrPeriod ?? 14);
  }
  if (!runV1Setups && n >= 30) {
    const last = bars[n - 1], s30 = series.s30[n - 1], s60 = series.s60[n - 1], e10 = series.e10[n - 1], e20 = series.e20[n - 1];
    const cTop = Math.max(s30, s60), cBot = Math.min(s30, s60), eTop = Math.max(e10, e20), eBot = Math.min(e10, e20);
    const sync = (last.c > eTop && last.c > cTop && s30 > s60) ? "Bullish Sync"
      : (last.c < eBot && last.c < cBot && s30 < s60) ? "Bearish Sync" : "Wait (Out of Sync)";
    baseState = { sync, regime: "Cloud Retest", magnetAtr: atrArr[n - 1] > 0 ? Math.abs(last.c - e20) / atrArr[n - 1] : NaN };
  }

  if (enableCloudRetest && n >= 30) {
    const retests = scanCloudRetestCandidates(bars, series, atrArr, inputs, tick);
    // Merge by bar index (Cloud Retest takes precedence on same bar)
    const byBar = new Map();
    for (const s of rawSignals) byBar.set(s.i, s);
    for (const s of retests) byBar.set(s.i, s);
    rawSignals = [...byBar.values()].sort((a, b) => a.i - b.i);
  }

  const htf = computeHtfTrendSeries(bars, {
    htfBars,
    chartTf,
    htfFastPeriod: inputs.htfFastPeriod ?? 20,
    htfSlowPeriod: inputs.htfSlowPeriod ?? 50,
  });
  const cvdInfo = computeRollingCvd(bars, inputs.cvdWindowMin ?? 15, chartTf);

  if (n < 30) {
    return {
      series,
      atrArr,
      state: baseState,
      htf,
      cvdInfo,
      signals: [],
      blockedSignals: [],
      stats: { total: 0, aPlus: 0, armed: 0, blockedL3: 0, filteredCore: 0 },
      liveState: {
        htfLabel: "Warmup",
        vpLabel: "Warmup",
        deltaFpLabel: "—",
        absorptionLabel: "—",
        sessionLabel: "—",
        atrTicks: NaN,
        atrOk: false,
        cvdVal: NaN,
        bookLabel: "N/A",
      },
    };
  }

  const dec = decimalsForTick(tick);
  const deadZoneMode = inputs.deadZoneMode ?? "CME Auto";
  const applyDeadZone = deadZoneMode === "Always" || (deadZoneMode === "CME Auto" && CME_ROOT_RE.test(String(symbol || "")));
  const dzStart = inputs.deadZoneStartEt ?? 14;
  const dzEnd = inputs.deadZoneEndEt ?? 17;
  const useMinAtr = inputs.useMinAtr !== false;
  const minAtrTicks = inputs.minAtrTicks ?? 25;
  const minAtrPts = minAtrTicks * tick;
  const useHtfTrend = inputs.useHtfTrend !== false;

  const requireVpNode = inputs.requireVpNode === true;
  const requireOfTrigger = inputs.requireOfTrigger === true;
  const blockOppStacked = inputs.blockOppStacked === true;
  const blockIntoPoc = inputs.blockIntoPoc === true;
  const vpOpts = {
    lookback: inputs.vpLookbackBars ?? 144,
    binTicks: inputs.vpBinTicks ?? 5,
    pocBlockTicks: inputs.pocBlockTicks ?? 25,
  };
  const fpOpts = {
    imbRatio: inputs.fpImbRatio ?? 3.0,
    imbMinVol: inputs.fpImbMinVol ?? 8,
    stackedMin: inputs.fpStackedMin ?? 3,
  };
  const ofOpts = {
    initDeltaPct: inputs.initDeltaPct ?? 15,
    cvdDivLookback: inputs.cvdDivLookback ?? 10,
  };

  const cvdMode = inputs.cvdMode ?? "Score (Tag)";
  const whaleGuardMode = inputs.whaleGuardMode ?? "Filter (Block)";
  const whaleOpts = {
    whaleMinSize: inputs.whaleMinSize ?? 50,
    whaleBandTicks: inputs.whaleBandTicks ?? 200,
    shallowBandTicks: inputs.shallowBandTicks ?? 20,
  };
  const rrCap = inputs.rrCap ?? 5.0;
  const riskUsd = inputs.riskUsd ?? 500;
  const minGrade = inputs.minGrade ?? "All (A+/A/B)";

  const columns = whaleGuardMode === "Off" ? [] : getHeatColumns({ heat }, symbol, bars, inputs.heatLookback ?? 400, chartTf);
  const colByBar = new Map();
  for (const col of columns) {
    const idx = barIndexAt(bars, col.t);
    if (idx < 0 || idx >= n) continue;
    if (col.t >= bars[idx].t + barSpan(bars, idx)) continue;
    const prev = colByBar.get(idx);
    if (!prev || col.t >= prev.t) colByBar.set(idx, col);
  }

  const accepted = [];
  const blockedSignals = [];
  let filteredCore = 0;
  let blockedL3 = 0;
  let aPlus = 0;
  let armedCount = 0;

  for (const raw of rawSignals) {
    const i = raw.i;
    const curAtr = atrArr[i];
    const atrTicks = tick > 0 && Number.isFinite(curAtr) ? curAtr / tick : NaN;

    const hrEt = getEtHour(raw.t);
    if (applyDeadZone && isInHourWindow(hrEt, dzStart, dzEnd)) { filteredCore++; continue; }
    if (useMinAtr && (!Number.isFinite(curAtr) || curAtr < minAtrPts - 1e-9)) { filteredCore++; continue; }

    const htfDir = htf.dir[i];
    if (useHtfTrend && htfDir !== 0 && htfDir !== raw.dir) { filteredCore++; continue; }

    const cvdVal = cvdInfo.delta[i];
    const hasCvd = Number.isFinite(cvdVal);
    const cvdAligned = hasCvd ? (raw.dir > 0 ? cvdVal > 0 : cvdVal < 0) : null;
    if (cvdMode === "Strict Filter" && hasCvd && !cvdAligned) { filteredCore++; continue; }

    const b = bars[i];
    const prev = bars[Math.max(0, i - 1)];
    const retestPx = raw.dir > 0 ? Math.min(b.l, prev.l) : Math.max(b.h, prev.h);
    const vpInfo = analyzeVolumeProfile(bars, i, raw.entry, retestPx, raw.dir, tick, vpOpts);
    if (requireVpNode && vpInfo && !vpInfo.isNode) { filteredCore++; continue; }

    const fpInfo = analyzeFootprintBar(b, raw.dir, tick, fpOpts);
    const ofInfo = analyzeRetestOrderflow(bars, i, raw.dir, cvdInfo, ofOpts);

    // Core verified Orderflow confirmation (CVD Absorption Div OR Initiative Delta >=15% OR FP 3:1 Stacked Imb)
    if (requireOfTrigger && (ofInfo.hasDelta || fpInfo.hasFp)) {
      const hasVerifiedOf = ofInfo.cvdDiv || ofInfo.initiativeDelta || fpInfo.stackedAligned;
      if (!hasVerifiedOf) { filteredCore++; continue; }
    }

    // Check fill bar for opposing stacked imbalance (Dec 2 20:15 exhaustion warning!)
    const fillBar = raw.fillIdx != null && raw.fillIdx > i && raw.fillIdx < n ? bars[raw.fillIdx] : null;
    const fpFill = fillBar ? analyzeFootprintBar(fillBar, raw.dir, tick, fpOpts) : null;
    const oppFillStack = Boolean(fpFill?.stackedOpp);

    const snap = colByBar.get(i) || null;
    const bookInfo = whaleGuardMode !== "Off" && snap
      ? analyzeOrderBook(snap, raw.entry, raw.dir, tick, whaleOpts)
      : null;

    let blockReason = null;
    let blockLabel = null;
    if (whaleGuardMode === "Filter (Block)" && bookInfo?.hasOpposingWall) {
      blockReason = "WALL";
      blockLabel = `L3 WHALE WALL (${Math.round(bookInfo.oppMaxSz)} @ ${fmtPx(bookInfo.oppMaxPrice, dec)})`;
    } else if (blockOppStacked && fpInfo.stackedOpp) {
      blockReason = "STACK";
      blockLabel = `OPPOSING STACKED IMBALANCE (${fpInfo.oppRun}t 3:1+)`;
    } else if (blockIntoPoc && vpInfo?.intoPoc) {
      blockReason = "POC";
      blockLabel = `SLAMMING INTO VP POC (${fmtPx(vpInfo.pocPrice, dec)})`;
    }
    const isBlocked = Boolean(blockReason);

    const tpCap = snapTick(raw.dir > 0 ? raw.entry + rrCap * raw.risk : raw.entry - rrCap * raw.risk, tick);

    const vpSummary = vpInfo
      ? `${vpInfo.isLvn ? "VP LVN Rejection" : vpInfo.isHvn ? "VP HVN Defense" : "Mid-Vol"} (${vpInfo.volRatio.toFixed(2)}x avg @ ${fmtPx(retestPx, dec)})${vpInfo.vaTag ? ` · ${vpInfo.vaTag}` : ""} | POC ${fmtPx(vpInfo.pocPrice, dec)}, VA ${fmtPx(vpInfo.valPrice, dec)}–${fmtPx(vpInfo.vahPrice, dec)}`
      : "VP Warmup";

    const absParts = [];
    if (ofInfo.cvdDiv) absParts.push("CVD Absorption Divergence ✓");
    if (ofInfo.initiativeDelta) absParts.push(`Initiative Delta +${Math.round(ofInfo.deltaPct)}% ✓`);
    else if (Number.isFinite(ofInfo.deltaPct)) absParts.push(`Bar Delta ${ofInfo.deltaPct >= 0 ? "+" : ""}${Math.round(ofInfo.deltaPct)}%`);
    if (ofInfo.deltaFlipAbsorption) absParts.push(`Delta-Flip (${Math.round(ofInfo.d1)}->${ofInfo.d0 >= 0 ? "+" : ""}${Math.round(ofInfo.d0)}) ✓`);
    else if (ofInfo.passiveBarAbsorption) absParts.push(`Passive Bar Absorption (${Math.round(ofInfo.d0)} on aligned close)`);
    if (cvdMode !== "Off" && hasCvd) absParts.push(`${inputs.cvdWindowMin ?? 15}m CVD ${cvdVal >= 0 ? "+" : ""}${Math.round(cvdVal)} ${cvdAligned ? "✓" : "✗"}`);
    const absorptionSummary = absParts.length ? absParts.join(" | ") : "Delta N/A";

    const fpBookParts = [];
    if (fpInfo.hasFp) {
      if (fpInfo.stackedAligned) fpBookParts.push(`FP Stacked Imb (${fpInfo.alignedRun}t 3:1+) ✓`);
      else if (fpInfo.stackedOpp) fpBookParts.push(`⚠ Opposing FP Stack (${fpInfo.oppRun}t 3:1+)`);
      else fpBookParts.push(`FP POC ${fmtPx(fpInfo.pocPrice, dec)}`);
    } else {
      fpBookParts.push("Footprint N/A");
    }
    if (whaleGuardMode === "Off") {
      fpBookParts.push("L3 Off");
    } else if (bookInfo) {
      fpBookParts.push(bookInfo.hasOpposingWall
        ? `⚠ Opp Wall ${Math.round(bookInfo.oppMaxSz)} @ ${fmtPx(bookInfo.oppMaxPrice, dec)} (${Math.round(bookInfo.oppNearDist)}t)`
        : `L3 Walls (${whaleOpts.whaleBandTicks}t) Clear ✓`);
      if (Number.isFinite(bookInfo.magnetRatio)) {
        const magNote = bookInfo.hasLiquidityMagnet ? " Magnet ✓" : bookInfo.isStopHuntHeavySupport ? " ⚠ Heavy Support (Stop-Hunt Risk)" : "";
        fpBookParts.push(`L20 ${bookInfo.magnetRatio.toFixed(2)}x${magNote}`);
      }
      if (bookInfo.hasSupportingWall) fpBookParts.push(`Sup Wall ${Math.round(bookInfo.supMaxSz)} ✓`);
    } else {
      fpBookParts.push("L3 Book N/A");
    }
    const fpBookSummary = fpBookParts.join(" | ");

    const htfTxt = !useHtfTrend ? "1H HTF Off" : htfDir === 0 ? "1H Warmup" : `1H ${htfDir > 0 ? "BULL (20>50)" : "BEAR (20<50)"} ✓`;
    const atrTxt = Number.isFinite(curAtr) ? `ATR ${fmtPx(curAtr, dec)} (${Math.round(atrTicks)}t${useMinAtr ? ` >= ${minAtrTicks}t ✓` : ""})` : "ATR N/A";
    const sessTxt = applyDeadZone ? `${getEtClock(raw.t)} ✓` : "Session All";

    const drivers = buildDriverTags({ sig: raw, vpInfo, fpInfo, ofInfo, bookInfo, cvdAligned });

    const sig = {
      ...raw,
      rrCap,
      tpCap,
      htfDir,
      cvdVal,
      cvdAligned,
      vpInfo,
      fpInfo,
      ofInfo,
      bookInfo,
      oppFillStack,
      drivers,
      blocked: isBlocked,
      blockReason,
      blockLabel,
      vpSummary,
      absorptionSummary,
      fpBookSummary,
      filterSummary: `${htfTxt} | ${atrTxt} | ${sessTxt}`,
    };

    const g = gradeSignal(sig, { vpInfo, fpInfo, ofInfo, cvdAligned, bookInfo, drivers });
    sig.grade = g.grade;
    sig.color = g.color;
    sig.badge = g.badge;
    sig.tooltip = formatV2Tooltip(sig, dec, tick, symbol, riskUsd, tagLabel);

    if (isBlocked) {
      blockedL3++;
      blockedSignals.push(sig);
      continue;
    }

    if (!sig.armed) {
      if (minGrade === "A+ Only" && sig.grade !== "A+") continue;
      if (minGrade === "A & A+ Only" && sig.grade === "B") continue;
    }

    if (sig.armed) armedCount++;
    if (sig.grade === "A+") aPlus++;
    accepted.push(sig);
  }

  // Live current-bar status readout
  const lastIdx = n - 1;
  const lastBar = bars[lastIdx];
  const lastClosedIdx = Math.max(0, n - 2);
  const lastAtr = atrArr[lastIdx];
  const lastAtrTicks = tick > 0 && Number.isFinite(lastAtr) ? lastAtr / tick : NaN;
  const lastHtfDir = htf.dir[lastIdx];
  const htfLabel = !useHtfTrend
    ? "Off"
    : lastHtfDir > 0
      ? "Bull (20 > 50)"
      : lastHtfDir < 0
        ? "Bear (20 < 50)"
        : `Warmup (${htf.htfCount}h)`;
  const lastEtHr = getEtHour(lastBar.t);
  const inDeadZone = applyDeadZone && isInHourWindow(lastEtHr, dzStart, dzEnd);
  const sessionLabel = !applyDeadZone
    ? `Active (${getEtClock(lastBar.t)})`
    : inDeadZone
      ? `Dead Zone (${dzStart}-${dzEnd} ET)`
      : `Active (${getEtClock(lastBar.t)})`;
  const lastCvd = cvdInfo.delta[lastIdx];

  const liveDir = lastHtfDir !== 0 ? lastHtfDir : (baseState.sync.startsWith("Bear") ? -1 : 1);
  const liveVp = analyzeVolumeProfile(bars, lastIdx, lastBar.c, lastBar.c, liveDir, tick, vpOpts);
  const vpLabel = liveVp ? `${liveVp.nodeType} (${liveVp.volRatio.toFixed(2)}x) · POC ${fmtPx(liveVp.pocPrice, dec)}` : "Warmup";

  const liveFp = analyzeFootprintBar(bars[lastClosedIdx], liveDir, tick, fpOpts);
  const liveOf = analyzeRetestOrderflow(bars, lastClosedIdx, liveDir, cvdInfo, ofOpts);
  const deltaPart = Number.isFinite(liveOf.deltaPct)
    ? `${liveOf.deltaPct >= 0 ? "+" : ""}${Math.round(liveOf.deltaPct)}%${liveOf.initiativeDelta ? " Init ✓" : ""}`
    : "N/A";
  const fpPart = liveFp.hasFp
    ? (liveFp.maxBuyRun >= 3 ? `Stack ${liveFp.maxBuyRun}t Buy` : liveFp.maxSellRun >= 3 ? `Stack ${liveFp.maxSellRun}t Sell` : "No 3:1 Stack")
    : "No FP";
  const deltaFpLabel = `${deltaPart} · ${fpPart}`;

  const absFlags = [];
  if (liveOf.cvdDiv) absFlags.push("CVD Div ✓");
  if (liveOf.deltaFlipAbsorption) absFlags.push("Delta-Flip ✓");
  const absorptionLabel = absFlags.length ? absFlags.join(" · ") : (Number.isFinite(lastCvd) ? `15m CVD ${lastCvd >= 0 ? "+" : ""}${Math.round(lastCvd)}` : "Quiet");

  const liveSnap = whaleGuardMode === "Off"
    ? null
    : (getLatestBook({ book }, symbol) || colByBar.get(lastIdx) || colByBar.get(lastClosedIdx) || null);
  const liveBookInfo = liveSnap ? analyzeOrderBook(liveSnap, lastBar.c, liveDir, tick, whaleOpts) : null;

  let bookLabel = whaleGuardMode === "Off" ? "Off" : "N/A (No Book)";
  if (liveBookInfo) {
    const walls = [];
    if (liveBookInfo.bidMaxSz >= whaleOpts.whaleMinSize) walls.push(`Bid ${Math.round(liveBookInfo.bidMaxSz)}@${fmtPx(liveBookInfo.bidMaxPrice, dec)}`);
    if (liveBookInfo.askMaxSz >= whaleOpts.whaleMinSize) walls.push(`Ask ${Math.round(liveBookInfo.askMaxSz)}@${fmtPx(liveBookInfo.askMaxPrice, dec)}`);
    const l20 = (liveBookInfo.bid20 + liveBookInfo.ask20) > 0
      ? `L20 ${liveBookInfo.bid20 >= liveBookInfo.ask20 ? `${(liveBookInfo.bid20 / Math.max(1, liveBookInfo.ask20)).toFixed(1)}x Bid` : `${(liveBookInfo.ask20 / Math.max(1, liveBookInfo.bid20)).toFixed(1)}x Ask`}`
      : "";
    bookLabel = walls.length ? `${walls.join(" · ")}${l20 ? ` | ${l20}` : ""}` : `Clear (${whaleOpts.whaleBandTicks}t)${l20 ? ` | ${l20}` : ""}`;
  }

  return {
    series,
    atrArr,
    state: baseState,
    htf,
    cvdInfo,
    signals: accepted,
    blockedSignals,
    stats: { total: accepted.length, aPlus, armed: armedCount, blockedL3, filteredCore },
    liveState: {
      htfLabel,
      vpLabel,
      deltaFpLabel,
      absorptionLabel,
      sessionLabel,
      atrTicks: lastAtrTicks,
      atrOk: !useMinAtr || (Number.isFinite(lastAtr) && lastAtr >= minAtrPts - 1e-9),
      cvdVal: lastCvd,
      bookLabel,
    },
  };
}

function makeCloudInputs({
  enableCloudRetestDefault = true,
  enableTrapDefault = false,
  enableClusterDefault = false,
  requireStopTriggerDefault = true,
  onlyTightOrHammerDefault = true,
  cvdModeDefault = "Score (Tag)",
  useHtfDefault = true,
  requireVpNodeDefault = false,
  requireOfTriggerDefault = true,
  rrCapDefault = 5.0,
  minGapDefault = 4,
} = {}) {
  return [
    // EMAs & Cloud
    inp.num("ema10Period", "EMA 10 Length", 10, { min: 1, max: 500, step: 1, group: "EMAs" }),
    inp.num("ema20Period", "EMA 20 Length (Trail Line)", 20, { min: 1, max: 500, step: 1, group: "EMAs" }),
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

    // Entry Engines (V2 defaults to Sandeep's Cloud-Touch Retest + Stop-Order Entry)
    inp.bool("showSignals", "Show Entry Marks", true, "Signals"),
    inp.bool("showLabels", "Show Reason & Grade Badges", true, "Signals"),
    inp.bool("showBlocked", "Show Orderflow/L3-Blocked Marks", false, "Signals"),
    inp.bool("enableCloudRetest", "1. Cloud-Touch Retest (Stop-Entry) [Best]", enableCloudRetestDefault, "Signals"),
    inp.bool("requireStopTrigger", "Require Stop-Order Trigger (H+1t / L-1t)", requireStopTriggerDefault, "Signals"),
    inp.bool("onlyTightOrHammer", "Tight Candle (<=1.2 ATR) or Hammer Only", onlyTightOrHammerDefault, "Signals"),
    inp.num("maxTightAtr", "Max Tight Candle Range (ATR)", 1.2, { min: 0.5, max: 3.0, step: 0.1, group: "Signals" }),
    inp.bool("enableTrap", "2. 5m/15m Trap Setup", enableTrapDefault, "Signals"),
    inp.bool("enableCluster", "3. Cluster Expansion", enableClusterDefault, "Signals"),
    inp.bool("enablePullback", "4. Legacy 20 EMA Pullback", false, "Signals"),
    inp.bool("enableFade", "5. Trend Fading Reversal", false, "Signals"),
    inp.select("minGrade", "Min Signal Grade", "All (A+/A/B)", ["All (A+/A/B)", "A & A+ Only", "A+ Only"], "Signals"),
    inp.num("maxSignals", "Max Recent Marks", 40, { min: 1, max: 200, step: 1, group: "Signals" }),

    // Orderflow Retest Confirmation (CVD Div, Init Delta, FP Stack, VP)
    inp.bool("requireOfTrigger", "Require Orderflow (CVD Div / Init Delta / FP Stack)", requireOfTriggerDefault, "Orderflow Retest"),
    inp.bool("requireVpNode", "Require VP Node (LVN or HVN)", requireVpNodeDefault, "Orderflow Retest"),
    inp.bool("blockOppStacked", "Block Opposing FP Stacked Imbalance", false, "Orderflow Retest"),
    inp.bool("blockIntoPoc", "Block Slamming Into VP POC", false, "Orderflow Retest"),
    inp.num("vpLookbackBars", "Rolling VP Lookback Bars (12h=144)", 144, { min: 20, max: 600, step: 12, group: "Orderflow Retest" }),
    inp.num("vpBinTicks", "VP Bin Width (Ticks, 5=$0.50 GC)", 5, { min: 1, max: 50, step: 1, group: "Orderflow Retest" }),
    inp.num("pocBlockTicks", "POC Front-Run Distance (Ticks)", 25, { min: 5, max: 200, step: 5, group: "Orderflow Retest" }),
    inp.num("initDeltaPct", "Initiative Bar Delta Min %", 15, { min: 5, max: 60, step: 1, group: "Orderflow Retest" }),
    inp.num("fpImbRatio", "Footprint Imbalance Ratio (3:1)", 3.0, { min: 1.5, max: 10, step: 0.5, group: "Orderflow Retest" }),
    inp.num("fpImbMinVol", "Footprint Imbalance Min Lots", 8, { min: 2, max: 200, step: 1, group: "Orderflow Retest" }),
    inp.num("fpStackedMin", "Stacked Imbalance Min Ticks", 3, { min: 2, max: 8, step: 1, group: "Orderflow Retest" }),
    inp.num("cvdDivLookback", "CVD Divergence Lookback Bars", 10, { min: 4, max: 40, step: 1, group: "Orderflow Retest" }),

    // CVD & L3 Book
    inp.select("cvdMode", "15m CVD Mode", cvdModeDefault, ["Score (Tag)", "Strict Filter", "Off"], "CVD & L3 Book"),
    inp.num("cvdWindowMin", "CVD Window (Minutes)", 15, { min: 1, max: 120, step: 1, group: "CVD & L3 Book" }),
    inp.select("whaleGuardMode", "L3 Whale Wall Guard", "Filter (Block)", ["Filter (Block)", "Warn Only", "Off"], "CVD & L3 Book"),
    inp.num("whaleMinSize", "Whale Wall Min Lots", 50, { min: 5, max: 2000, step: 5, group: "CVD & L3 Book" }),
    inp.num("whaleBandTicks", "L3 Scan Distance (Ticks)", 200, { min: 20, max: 1000, step: 10, group: "CVD & L3 Book" }),
    inp.num("shallowBandTicks", "L20 Magnet Band (Ticks)", 20, { min: 5, max: 100, step: 5, group: "CVD & L3 Book" }),
    inp.num("heatLookback", "L3 History Lookback Bars", 400, { min: 20, max: 2000, step: 20, group: "CVD & L3 Book" }),

    // 1H HTF Trend Filter (97% of 2-year Cloud-Touch profit!)
    inp.bool("useHtfTrend", "1H HTF Trend Filter (EMA 20/50)", useHtfDefault, "HTF Trend"),
    inp.num("htfFastPeriod", "1H Fast EMA", 20, { min: 2, max: 200, step: 1, group: "HTF Trend" }),
    inp.num("htfSlowPeriod", "1H Slow EMA", 50, { min: 5, max: 400, step: 1, group: "HTF Trend" }),
    inp.bool("showHtfLines", "Plot 1H EMA 20 / 50 Lines", false, "HTF Trend"),

    // VWAP
    inp.bool("showVwap", "Show Session VWAP", true, "VWAP"),
    inp.bool("useVwapFilter", "Use VWAP Alignment Filter", false, "VWAP"),
    inp.select("vwapAnchor", "VWAP Anchor", "Session", ["Session", "Week", "Month"], "VWAP"),
    inp.color("vwapColor", "theme:line8", "VWAP Color", "VWAP"),
    inp.num("vwapOpacity", "VWAP Opacity %", 80, { min: 0, max: 100, step: 1, group: "VWAP" }),

    // Session & Volatility
    inp.select("deadZoneMode", "Skip Dead Zone (14-17 ET)", "CME Auto", ["CME Auto", "Always", "Off"], "Session & Vol"),
    inp.num("deadZoneStartEt", "Dead Zone Start (ET Hour)", 14, { min: 0, max: 23, step: 1, group: "Session & Vol" }),
    inp.num("deadZoneEndEt", "Dead Zone End (ET Hour)", 17, { min: 0, max: 23, step: 1, group: "Session & Vol" }),
    inp.bool("useMinAtr", "Min Volatility Floor (ATR)", true, "Session & Vol"),
    inp.num("minAtrTicks", "Min ATR (Ticks, 25 = $2.50 GC)", 25, { min: 1, max: 500, step: 1, group: "Session & Vol" }),
    inp.num("atrPeriod", "ATR Period", 14, { min: 2, max: 100, step: 1, group: "Session & Vol" }),
    inp.num("clusterLookback", "Cluster Lookback Bars", 6, { min: 3, max: 20, step: 1, group: "Session & Vol" }),
    inp.num("clusterAtrMult", "Max Cluster Spread (ATR)", 1.15, { min: 0.2, max: 3.0, step: 0.05, group: "Session & Vol" }),
    inp.num("magnetAtrMult", "Max Magnet Distance (ATR)", 2.0, { min: 0.5, max: 5.0, step: 0.1, group: "Session & Vol" }),
    inp.num("minBodyRatio", "Min Breakout Candle Body", 0.42, { min: 0.1, max: 0.9, step: 0.02, group: "Session & Vol" }),
    inp.num("minSignalGap", "Min Bars Between Marks", minGapDefault, { min: 1, max: 50, step: 1, group: "Session & Vol" }),

    // Exit Plan & Risk Sizing
    inp.num("rrCap", "Trail Hard Cap (R)", rrCapDefault, { min: 2.0, max: 8.0, step: 0.5, group: "Trade Plan" }),
    inp.num("riskUsd", "Fixed Risk Budget ($)", 500, { min: 50, max: 50000, step: 50, group: "Trade Plan" }),
    inp.bool("showLastTradePlan", "Draw Latest Trade Plan Lines", true, "Trade Plan"),

    // Display
    inp.bool("showReadout", "Show Live Orderflow Box", true, "Display"),
    { ...inp.width(1, "EMA 10 Width"), group: "Display" },
    { ...inp.smooth(false), group: "Display" },
    { ...inp.source(), group: "Display" },
  ];
}

function renderCloudV2({ bars, inputs, tick, symbol, chartTf, htfBars, heat, book }, tagLabel, isT5 = false) {
  if (!bars.length) return emptyResult();
  const r = emptyResult();
  const { series, atrArr, htf, signals, blockedSignals, stats, liveState } = scanCloudV2(bars, inputs, {
    tick,
    symbol,
    chartTf,
    htfBars,
    heat,
    book,
    tagLabel,
  });
  const { e10, e20, s30, s60, vwap } = series;
  const sm = { smooth: inputs.smooth };

  if (inputs.showEmas) {
    r.plots.push(line("e10", "EMA 10", e10, inputs.ema10Color, inputs.width, sm));
    r.plots.push(line("e20", "EMA 20 (Trail)", e20, inputs.ema20Color, Math.min(10, inputs.width + 1), sm));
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

  if (inputs.showHtfLines) {
    r.plots.push(line("htfFast", "1H EMA Fast", htf.fast, "theme:line3", Math.max(1, inputs.width), { ...sm, dash: true, priceLabel: false }));
    r.plots.push(line("htfSlow", "1H EMA Slow", htf.slow, "theme:line4", Math.max(1, inputs.width), { ...sm, dash: true, priceLabel: false }));
  }

  if (inputs.showVwap) {
    r.plots.push(line("vwap", "VWAP", vwap.vwap, alpha(inputs.vwapColor, inputs.vwapOpacity), inputs.width, { ...sm, breaks: vwap.breaks }));
  }

  if (inputs.showSignals) {
    const maxM = inputs.maxSignals ?? 40;
    const shown = signals.slice(-maxM);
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
        size: s.grade === "A+" || s.armed ? 9 : 8,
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
          background: fade(s.color, s.grade === "A+" || s.armed ? 94 : 84),
          color: s.color,
          tooltip: s.tooltip,
          accent: s.color,
        });
      }
    }

    if (inputs.showBlocked && blockedSignals.length) {
      const shownBlk = blockedSignals.slice(-Math.min(15, maxM));
      for (const s of shownBlk) {
        const b = bars[s.i];
        const a = Number.isFinite(atrArr[s.i]) && atrArr[s.i] > 0 ? atrArr[s.i] : Math.max(b.h - b.l, tick * 4);
        const labelPrice = s.dir > 0 ? b.l - a * 0.35 : b.h + a * 0.35;
        r.shapes.push({
          kind: "label",
          i: s.i,
          t: s.t,
          price: labelPrice,
          position: s.dir > 0 ? "below" : "above",
          text: s.badge,
          textSize: 9,
          textColor: "theme:text",
          background: fade(COL_BLOCKED, 55),
          color: COL_BLOCKED,
          tooltip: s.tooltip,
          accent: COL_BLOCKED,
        });
      }
    }

    if (inputs.showLastTradePlan && shown.length) {
      const lastSig = shown[shown.length - 1];
      const endI = Math.min(bars.length - 1, Math.max(lastSig.i + 1, bars.length - 1));
      if (bars.length - 1 - lastSig.i <= 120) {
        const planLines = [
          { px: lastSig.entry, col: fade(lastSig.armed ? COL_ARMED : "theme:text", 80), dash: [4, 4] },
          { px: lastSig.sl, col: "theme:down/85", dash: [5, 3] },
          { px: lastSig.tp1Swing, col: "theme:line2/85", dash: [2, 3] },
          { px: lastSig.ctc, col: "theme:line1/80", dash: [3, 4] },
          { px: lastSig.tpCap, col: "theme:up/75", dash: [6, 4] },
        ];
        for (const pl of planLines) {
          if (!Number.isFinite(pl.px)) continue;
          r.shapes.push({
            kind: "line",
            i: lastSig.i,
            i2: endI,
            t: lastSig.t,
            price: pl.px,
            price2: pl.px,
            color: pl.col,
            width: 1,
            dash: pl.dash,
            extend: true,
          });
        }
      }
    }
  }

  if (inputs.showReadout) {
    const atrStr = Number.isFinite(liveState.atrTicks)
      ? `${Math.round(liveState.atrTicks)}t ${liveState.atrOk ? "✓" : `(<${inputs.minAtrTicks}t)`}`
      : "—";
    const cvdStr = Number.isFinite(liveState.cvdVal)
      ? `${liveState.cvdVal >= 0 ? "+" : ""}${Math.round(liveState.cvdVal)} (${liveState.cvdVal >= 0 ? "Buy" : "Sell"})`
      : "N/A";
    const summary = `${stats.total} marks (${stats.aPlus} A+${stats.armed ? ` · ${stats.armed} ARMED` : ""}${stats.blockedL3 ? ` · ${stats.blockedL3} blk` : ""})`;
    r.table = {
      position: "top_right",
      rows: isT5
        ? [
          [tagLabel, summary],
          ["1H HTF Trend", liveState.htfLabel],
          ["VP Node (12h)", liveState.vpLabel],
          ["15m CVD", `${cvdStr}${inputs.cvdMode === "Strict Filter" ? " [Strict]" : ""}`],
          ["Delta · FP", liveState.deltaFpLabel],
          ["L3 Book", liveState.bookLabel],
        ]
        : [
          [tagLabel, summary],
          ["1H HTF Trend", liveState.htfLabel],
          ["VP Node (12h)", liveState.vpLabel],
          ["Delta · FP", liveState.deltaFpLabel],
          ["Absorption", liveState.absorptionLabel],
          ["L3 Book · Vol", `${liveState.bookLabel} · ${atrStr}`],
        ],
    };
  }

  if (!r.plots.length && !r.shapes.length) r.status = `All ${tagLabel} layers hidden`;
  return r;
}

export const cloudV2 = {
  id: "cloudv2",
  title: "CLOUD V 2.0",
  group: "Moving Averages",
  position: "overlay",
  needs: ["bars", "footprint", "book", "htfBars"],
  zoneFrames: (inputs, chartTf) => (inputs.useHtfTrend !== false && (!chartTf || chartTf < 3600) ? [3600] : []),
  titleInputs: ["ema10Period", "ema20Period", "maxTightAtr", "initDeltaPct"],
  description: "Sandeep Cloud-Touch Retest + Orderflow & L3 Engine (2-year GC PF 1.52-1.55, P>0 100%): Stop-Order Entry (H+1t/L-1t), Tight Candle-Low SL, 1H HTF, CVD Absorption Div, FP 3:1 Stack, Initiative Delta, VP LVN/HVN, L3 Whale Guard & Swing-High TP1 + Trail.",
  inputs: makeCloudInputs({
    enableCloudRetestDefault: true,
    enableTrapDefault: false,
    enableClusterDefault: false,
    requireStopTriggerDefault: true,
    onlyTightOrHammerDefault: true,
    cvdModeDefault: "Score (Tag)",
    useHtfDefault: true,
    requireVpNodeDefault: false,
    requireOfTriggerDefault: true,
    rrCapDefault: 5.0,
    minGapDefault: 4,
  }),
  compute(ctx) {
    return renderCloudV2(ctx, "CLOUD V 2.0", false);
  },
};

export const cloudT5 = {
  id: "cloudt5",
  title: "CLOUD T5",
  group: "Moving Averages",
  position: "overlay",
  needs: ["bars", "footprint", "book", "htfBars"],
  zoneFrames: (inputs, chartTf) => (inputs.useHtfTrend !== false && (!chartTf || chartTf < 3600) ? [3600] : []),
  titleInputs: ["ema10Period", "ema20Period", "cvdWindowMin", "minAtrTicks"],
  description: "Strict T5 + 1H HTF preset (Trap + Cluster + Strict 15m CVD + L3 Whale Guard + 20-EMA Trail).",
  inputs: makeCloudInputs({
    enableCloudRetestDefault: false,
    enableTrapDefault: true,
    enableClusterDefault: true,
    requireStopTriggerDefault: false,
    onlyTightOrHammerDefault: false,
    cvdModeDefault: "Strict Filter",
    useHtfDefault: true,
    requireVpNodeDefault: false,
    requireOfTriggerDefault: false,
    rrCapDefault: 4.0,
    minGapDefault: 8,
  }),
  compute(ctx) {
    return renderCloudV2(ctx, "CLOUD T5", true);
  },
};
