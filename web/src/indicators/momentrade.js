// Momentrade Order Flow & Footprint Strategies for Gravity Charts:
//   1. MT - Initiative Drive (IDC)          [id: "mt_idc"]
//   2. MT - Key Auction Reversal (KAR)      [id: "mt_kar"]
//   3. MT - Range Breakout (A&D / 1-2-3)    [id: "mt_ad_123"]
//   4. MT - Delta Unwinding                 [id: "mt_unwind"]
//   5. MT - Failed Breakout                 [id: "mt_fbo"]
//   6. MT - Auction Imbalance               [id: "mt_imbalance"]
//   7. MT - All Setups (Combined)           [id: "mt_all"]

import { pick } from "./lib/color.js";
import { emptyResult, inp } from "./lib/common.js";
import { flowMissing, needing } from "./availability.js";
import { colorList, fade } from "./tone.js";
import { atr, sma, source } from "./lib/math.js";

// Each strategy marks its setups in one of these; the settings can replace any of them.
const COL_LONG = "theme:up";
const COL_SHORT = "theme:down";
const COL_NEUTRAL = "theme:line2";
const COL_UNWIND = "theme:line4";
const COL_KAR = "theme:line1";
const COL_AD = "theme:line5";

/** Default footprint row size in price points for each root symbol (matches GoCharting 5m settings). */
export function defaultRowStepPoints(symbol = "", tick = 0.25) {
  const s = String(symbol).toUpperCase();
  if (s.includes("NIFTY")) return 5.0; // 5-pt rows on NIFTY 5m (24380, 24385, 24390...)
  if (s.startsWith("NQ") || s.startsWith("MNQ")) return 2.0; // 2-pt rows on NQ 5m
  if (s.startsWith("GC") || s.startsWith("MGC")) return 1.0; // 1.0-pt rows on GC 5m
  if (s.startsWith("ES") || s.startsWith("MES")) return 1.0;
  return Math.max(tick * 4, 0.01);
}

/**
 * Aggregate raw footprint rows `[[ptIdx, sellVol, buyVol], ...]` into bucketed price rows of `stepPts`.
 * Returns sorted array of `{ key, price, bot, top, sell, buy, vol, delta, absDelta, shade }`:
 *   shade: "dark_green" | "light_green" | "dark_red" | "light_red" | "neutral"
 * plus bar summary `{ rows, maxVolRow, maxAbsDelta, barDelta, barVol }`.
 */
export function bucketFootprint(bar, tick, stepPts, darkThreshold = 0.55, lightThreshold = 0.28) {
  const step = Math.max(tick || 0.01, stepPts || defaultRowStepPoints("", tick));
  const raw = Array.isArray(bar.fp) ? bar.fp : [];
  const map = new Map();

  if (raw.length > 0 && tick > 0) {
    for (const [ptIdx, sell, buy] of raw) {
      const px = ptIdx * tick;
      const key = Math.floor(px / step + 1e-9);
      let row = map.get(key);
      if (!row) {
        row = { key, bot: key * step, top: (key + 1) * step, price: (key + 0.5) * step, sell: 0, buy: 0 };
        map.set(key, row);
      }
      row.sell += Number.isFinite(sell) ? sell : 0;
      row.buy += Number.isFinite(buy) ? buy : 0;
    }
  }

  const rows = [...map.values()].sort((a, b) => a.key - b.key);
  let maxVol = 0, maxVolRow = null, maxAbsDelta = 0;
  for (const r of rows) {
    r.vol = r.sell + r.buy;
    r.delta = r.buy - r.sell;
    r.absDelta = Math.abs(r.delta);
    if (r.vol > maxVol) { maxVol = r.vol; maxVolRow = r; }
    if (r.absDelta > maxAbsDelta) maxAbsDelta = r.absDelta;
  }

  for (const r of rows) {
    const ratio = maxAbsDelta > 0 ? r.absDelta / maxAbsDelta : 0;
    r.isPoc = maxVolRow === r;
    if (ratio >= darkThreshold) {
      r.shade = r.delta >= 0 ? "dark_green" : "dark_red";
    } else if (ratio <= lightThreshold) {
      r.shade = r.delta >= 0 ? "light_green" : "light_red";
    } else {
      r.shade = r.delta >= 0 ? "mid_green" : "mid_red";
    }
  }

  const hasSplit = bar.flowCoverage !== "unavailable" && Number.isFinite(bar.bv) && Number.isFinite(bar.sv);
  const barDelta = hasSplit ? bar.bv - bar.sv : rows.reduce((s, r) => s + r.delta, 0);
  const barVol = Number.isFinite(bar.v) && bar.v > 0 ? bar.v : rows.reduce((s, r) => s + r.vol, 0);
  return { rows, maxVolRow, maxAbsDelta, barDelta, barVol, step };
}

/**
 * Simulate Momentrade's institutional trade execution & trailing rules on closed bars:
 *  - Limit order at `entry` (or immediate fill when `orderType === "market"`).
 *  - Initial Stop Loss at `sl`. Risk `R = |entry - sl|`.
 *  - 1:1 Breakeven Rule: Once price reaches `entry + dir * R` (`tp1`), SL moves to `entry` (100% risk-free).
 *  - Single-Timeframe Candle-Close Trailing: After 1:1 is hit, SL trails behind each newly closed candle's
 *    low (for longs) or high (for shorts), locking in 1:2 to 1:8+ runners.
 */
export function simulateTrade(setup, bars, fromIdx, maxHoldBars = 36, tick = 0.01) {
  const { dir, entry, sl, orderType = "limit", waitRejection = false } = setup;
  const risk = Math.abs(entry - sl);
  if (!(risk > 0)) return { status: "invalid", rMult: 0, pts: 0 };

  const tp1 = entry + dir * risk;
  let filled = orderType === "market";
  let fillIdx = filled ? fromIdx - 1 : -1; // market order fills at close of signal bar (fromIdx - 1)
  let firstTouchIdx = -1;
  let curSl = sl;
  let beMoved = false;
  const endIdx = Math.min(bars.length - 1, fromIdx + maxHoldBars);
  const fillEps = Math.max(tick || 0, 1e-6);

  for (let k = fromIdx; k <= endIdx; k++) {
    const b = bars[k];
    if (!filled) {
      // If price blows past 2R before filling the pullback limit, cancel the un-triggered limit order
      if (dir > 0 ? b.h >= entry + 2.2 * risk : b.l <= entry - 2.2 * risk) {
        return { status: "expired", rMult: 0, pts: 0, tEnd: b.t };
      }
      if (waitRejection && firstTouchIdx < 0) {
        const zoneTouched = dir > 0 ? (b.l <= setup.zoneTop && b.h >= setup.zoneBot) : (b.h >= setup.zoneBot && b.l <= setup.zoneTop);
        if (zoneTouched) {
          const rejected = dir > 0 ? b.c > setup.zoneTop : b.c < setup.zoneBot;
          if (rejected) firstTouchIdx = k;
          else if (dir > 0 ? b.c < sl : b.c > sl) return { status: "invalidated", rMult: 0, pts: 0, tEnd: b.t };
        }
        continue;
      }
      // Strict trade-through fill at the exact limit price `entry`
      const tradedThrough = dir > 0 ? b.l <= entry - fillEps : b.h >= entry + fillEps;
      if (!tradedThrough) continue;
      filled = true;
      fillIdx = k;
    }

    // 1. Always check stop loss hit first (including on the limit fill bar `k === fillIdx`)
    const slHit = dir > 0 ? b.l <= curSl : b.h >= curSl;
    if (slHit) {
      const exitPx = curSl;
      const pts = dir * (exitPx - entry);
      const rMult = pts / risk;
      return {
        status: rMult > 0.05 ? "win" : rMult < -0.05 ? "loss" : "breakeven",
        fillIdx, exitIdx: k, tEnd: b.t, exitPx, pts, rMult, beMoved,
      };
    }

    // 2. Never book intra-bar targets or 1:1 breakeven on the limit fill bar (`k === fillIdx`),
    //    because on a pullback bar `b.h` (for longs) or `b.l` (for shorts) can occur BEFORE the limit fills.
    if (k > fillIdx) {
      const hit1R = dir > 0 ? b.h >= tp1 : b.l <= tp1;
      if (hit1R && !beMoved) {
        beMoved = true;
        curSl = entry;
      }
      if (beMoved) {
        if (dir > 0) curSl = Math.max(curSl, b.l);
        else curSl = Math.min(curSl, b.h);
      }
    }
  }

  if (!filled) return { status: "pending", rMult: 0, pts: 0, tEnd: null };
  const lastB = bars[endIdx];
  const pts = dir * (lastB.c - entry);
  const rMult = pts / risk;
  return {
    status: kStatus(rMult, endIdx === bars.length - 1),
    fillIdx, exitIdx: endIdx, tEnd: endIdx === bars.length - 1 ? null : lastB.t,
    exitPx: lastB.c, pts, rMult, beMoved,
  };
}

function kStatus(rMult, isLiveEnd) {
  if (isLiveEnd) return "active";
  if (rMult > 0.05) return "win";
  if (rMult < -0.05) return "loss";
  return "breakeven";
}

/**
 * Scan closed bars for all 6 Momentrade strategies.
 */
export function scanMomentradeSetups(bars, tick, symbol, inputs) {
  const n = bars.length;
  if (n < 15) return [];
  const stepPts = inputs.rowPoints > 0 ? inputs.rowPoints : defaultRowStepPoints(symbol, tick);
  const atrArr = atr(bars, 14);
  const volArr = source(bars, "volume");
  const volSma = sma(volArr, 14);
  const buckets = bars.map((b) => bucketFootprint(b, tick, stepPts, inputs.darkRatio ?? 0.55, inputs.lightRatio ?? 0.28));

  const setups = [];
  const activeIdCandles = []; // track recent ID candles for Delta Unwinding
  const listIdc = inputs.enableIdc !== false;
  const trackIdc = listIdc || inputs.enableUnwind !== false; // unwinding needs the drives even when they are not listed

  const lastClosed = n - 2; // never trigger on a still-forming bar (Manual Rule #4)
  const startBar = Math.max(14, lastClosed - (inputs.calcBars || 2500));

  for (let i = startBar; i <= lastClosed; i++) {
    const b = bars[i];
    const fp = buckets[i];
    const range = b.h - b.l;
    const body = Math.abs(b.c - b.o);
    const bodyHi = Math.max(b.o, b.c), bodyLo = Math.min(b.o, b.c);
    const curAtr = Number.isFinite(atrArr[i]) && atrArr[i] > 0 ? atrArr[i] : range || stepPts;
    const avgVol = Number.isFinite(volSma[i]) && volSma[i] > 0 ? volSma[i] : fp.barVol;
    const deltaPct = fp.barVol > 0 ? Math.abs(fp.barDelta) / fp.barVol : 0;

    // ------------------------------------------------------------------ 1. Initiative Drive Candle (IDC)
    if (trackIdc && range >= (inputs.idcMinAtr || 1.2) * curAtr && body >= (inputs.idcBodyRatio || 0.68) * range) {
      const dir = b.c > b.o ? 1 : -1;
      const volRatio = avgVol > 0 ? fp.barVol / avgVol : 1;
      const deltaAligned = dir > 0 ? fp.barDelta > 0 : fp.barDelta < 0;
      if (volRatio >= (inputs.idcVolMult || 1.35) && deltaAligned && deltaPct >= (inputs.idcMinDeltaPct || 0.15)) {
        // Find dark pocket positions inside the candle body
        const bodyPockets = fp.rows.filter(
          (r) => r.price >= bodyLo && r.price <= bodyHi && (r.shade === "dark_green" || r.shade === "dark_red")
        );
        if (bodyPockets.length > 0) {
          const midPx = (bodyHi + bodyLo) / 2;
          // Prefer opposite-color pocket (A-Type), or pocket closest to 50% retracement
          const aTypePockets = bodyPockets.filter((r) => (dir > 0 ? r.shade === "dark_red" : r.shade === "dark_green"));
          const bTypePockets = bodyPockets.filter((r) => (dir > 0 ? r.shade === "dark_green" : r.shade === "dark_red"));
          const chosenList = aTypePockets.length > 0 ? aTypePockets : bTypePockets;
          chosenList.sort((p, q) => Math.abs(p.price - midPx) - Math.abs(q.price - midPx));
          const pp = chosenList[0];
          const isAType = aTypePockets.length > 0;
          const isMultiPP = bTypePockets.length >= 2;
          const subtype = isAType ? "IDC-A" : isMultiPP ? "IDC-MultiPP" : "IDC-B";

          // Stop loss distance = distance from pocket to swing high/low placed on opposite side
          const swingDist = Math.max(stepPts * 1.5, dir > 0 ? b.h - pp.price : pp.price - b.l);
          const entry = pp.price;
          const sl = dir > 0 ? Math.min(b.l - tick, entry - swingDist) : Math.max(b.h + tick, entry + swingDist);

          const idSetup = {
            strategy: "IDC",
            subtype,
            i,
            t: b.t,
            dir,
            entry,
            sl,
            zoneTop: pp.top,
            zoneBot: pp.bot,
            pocRow: fp.maxVolRow,
            orderType: "limit",
            waitRejection: !isAType && !isMultiPP, // B-Type waits for first touch rejection
            color: dir > 0 ? COL_LONG : COL_SHORT,
          };
          if (listIdc) setups.push(idSetup);
          activeIdCandles.push(idSetup);
          if (activeIdCandles.length > 8) activeIdCandles.shift();
        }
      }
    }

    // ------------------------------------------------------------------ 2. Key Auction Reversal (KAR)
    if (inputs.enableKar !== false && i >= 4) {
      const prev = bars[i - 1], prevFp = buckets[i - 1];
      const move4 = b.h - Math.min(bars[i - 4].l, bars[i - 3].l, bars[i - 2].l);
      const drop4 = Math.max(bars[i - 4].h, bars[i - 3].h, bars[i - 2].h) - b.l;

      // Inverted-V Short at top: Uptrend -> Dark Green row in prev bar matches Dark Red row in current bar (±1 row) + light rows at top
      if (move4 >= 1.8 * curAtr && prev.c > prev.o && b.c < b.o) {
        const prevGreens = prevFp.rows.filter((r) => r.shade === "dark_green");
        const curReds = fp.rows.filter((r) => r.shade === "dark_red");
        let matched = null;
        for (const cr of curReds) {
          const mg = prevGreens.find((pg) => Math.abs(pg.key - cr.key) <= 1);
          if (mg) { matched = cr; break; }
        }
        const topRow = fp.rows[fp.rows.length - 1];
        const lightAtTop = !topRow || topRow.shade.startsWith("light_") || topRow.buy === 0 || topRow.sell === 0;
        if (matched && lightAtTop) {
          const swingHi = Math.max(prev.h, b.h);
          const entry = matched.price;
          const sl = Math.max(swingHi + tick, entry + stepPts);
          setups.push({
            strategy: "KAR",
            subtype: "KAR Inv-V",
            i,
            t: b.t,
            dir: -1,
            entry,
            sl,
            zoneTop: matched.top,
            zoneBot: matched.bot,
            orderType: "limit",
            waitRejection: false,
            color: COL_KAR,
          });
        }
      }

      // V-Bottom Long: Downtrend -> Dark Red row in prev bar matches Dark Green row in current bar (±1 row) + light rows at bottom
      if (drop4 >= 1.8 * curAtr && prev.c < prev.o && b.c > b.o) {
        const prevReds = prevFp.rows.filter((r) => r.shade === "dark_red");
        const curGreens = fp.rows.filter((r) => r.shade === "dark_green");
        let matched = null;
        for (const cg of curGreens) {
          const mr = prevReds.find((pr) => Math.abs(pr.key - cg.key) <= 1);
          if (mr) { matched = cg; break; }
        }
        const botRow = fp.rows[0];
        const lightAtBot = !botRow || botRow.shade.startsWith("light_") || botRow.buy === 0 || botRow.sell === 0;
        if (matched && lightAtBot) {
          const swingLo = Math.min(prev.l, b.l);
          const entry = matched.price;
          const sl = Math.min(swingLo - tick, entry - stepPts);
          setups.push({
            strategy: "KAR",
            subtype: "KAR V-Bot",
            i,
            t: b.t,
            dir: 1,
            entry,
            sl,
            zoneTop: matched.top,
            zoneBot: matched.bot,
            orderType: "limit",
            waitRejection: false,
            color: COL_KAR,
          });
        }
      }
    }

    // ------------------------------------------------------------------ 3. Range Breakout (A&D / 1-2-3)
    if (inputs.enableAd !== false && i >= 6) {
      // Check a 5-bar overlapping window before bar `i` (bars i-5 .. i-1)
      const refIdx = i - 5;
      const refBar = bars[refIdx], refFp = buckets[refIdx];
      let rHi = refBar.h, rLo = refBar.l, minVol = Infinity, netDelta = refFp.barDelta, overlapOk = true;
      for (let k = refIdx + 1; k < i; k++) {
        const kb = bars[k], kfp = buckets[k];
        const overlap = Math.min(rHi, kb.h) - Math.max(rLo, kb.l);
        if (overlap <= 0 || kb.h - kb.l > 1.8 * curAtr) { overlapOk = false; break; }
        rHi = Math.max(rHi, kb.h);
        rLo = Math.min(rLo, kb.l);
        minVol = Math.min(minVol, kfp.barVol);
        netDelta += kfp.barDelta;
      }
      // Rule 2: Volume must drop by >= 50% inside the range (Absorption)
      const volDropped = refFp.barVol > 0 && minVol <= 0.55 * refFp.barVol;
      if (overlapOk && volDropped && (rHi - rLo) <= 2.4 * curAtr && Math.abs(netDelta) > 0) {
        const biasDir = netDelta > 0 ? 1 : -1;
        const brokeOut = biasDir > 0 ? (b.c > rHi && bars[i - 1].c <= rHi) : (b.c < rLo && bars[i - 1].c >= rLo);
        const volExpand = fp.barVol >= 1.15 * minVol;
        if (brokeOut && volExpand) {
          const entry = b.c;
          const sl = biasDir > 0 ? rLo - tick : rHi + tick;
          setups.push({
            strategy: "A&D",
            subtype: `A&D ${biasDir > 0 ? "+NetΔ" : "-NetΔ"}`,
            i,
            t: refBar.t,
            tTrigger: b.t,
            dir: biasDir,
            entry,
            sl,
            zoneTop: rHi,
            zoneBot: rLo,
            orderType: "market",
            waitRejection: false,
            color: COL_AD,
          });
        }
      }
    }

    // ------------------------------------------------------------------ 4. Delta Unwinding
    if (inputs.enableUnwind !== false && activeIdCandles.length > 0) {
      for (let m = activeIdCandles.length - 1; m >= 0; m--) {
        const refId = activeIdCandles[m];
        if (i <= refId.i + 1 || i - refId.i > 24 || refId.unwound) continue;
        const refHvn = refId.pocRow;
        if (!refHvn) continue;
        // Price tests the ID reference area and prints opposite dark color at the HVN + breaks pocket
        const touchedHvn = b.l <= refHvn.top + stepPts && b.h >= refHvn.bot - stepPts;
        if (!touchedHvn) continue;
        const oppShade = refId.dir > 0 ? "dark_red" : "dark_green";
        const hasOppAtHvn = fp.rows.some((r) => r.shade === oppShade && Math.abs(r.key - refHvn.key) <= 1);
        const brokePocket = refId.dir > 0 ? (b.c < refId.zoneBot && fp.barDelta < 0) : (b.c > refId.zoneTop && fp.barDelta > 0);
        if (hasOppAtHvn && brokePocket) {
          refId.unwound = true;
          const unwindDir = -refId.dir;
          const entry = b.c;
          const sl = unwindDir > 0 ? Math.min(b.l - tick, entry - curAtr) : Math.max(b.h + tick, entry + curAtr);
          setups.push({
            strategy: "UNWIND",
            subtype: "Delta Unwind",
            i,
            t: b.t,
            dir: unwindDir,
            entry,
            sl,
            zoneTop: Math.max(refHvn.top, refId.zoneTop),
            zoneBot: Math.min(refHvn.bot, refId.zoneBot),
            orderType: "market",
            waitRejection: false,
            color: COL_UNWIND,
          });
          break;
        }
      }
    }

    // ------------------------------------------------------------------ 5. Failed Breakout (FBO)
    if (inputs.enableFbo !== false && i >= 10) {
      let swingHi = -Infinity, swingLo = Infinity;
      for (let k = i - 10; k < i; k++) {
        swingHi = Math.max(swingHi, bars[k].h);
        swingLo = Math.min(swingLo, bars[k].l);
      }
      // Upside Failed Breakout: sweeps above 10-bar high with Dark Green trapped in upper wick, closes back below swingHi
      if (b.h > swingHi + stepPts * 0.5 && b.c < swingHi && fp.barVol >= 1.2 * avgVol) {
        const trappedGreen = fp.rows.some((r) => r.price > Math.max(b.o, b.c) && r.shade === "dark_green");
        if (trappedGreen) {
          const entry = b.c;
          const sl = b.h + tick;
          setups.push({
            strategy: "FBO",
            subtype: "FBO Short",
            i,
            t: b.t,
            dir: -1,
            entry,
            sl,
            zoneTop: b.h,
            zoneBot: swingHi,
            orderType: "market",
            waitRejection: false,
            color: COL_NEUTRAL,
          });
        }
      }
      // Downside Failed Breakout: sweeps below 10-bar low with Dark Red trapped in lower wick, closes back above swingLo
      if (b.l < swingLo - stepPts * 0.5 && b.c > swingLo && fp.barVol >= 1.2 * avgVol) {
        const trappedRed = fp.rows.some((r) => r.price < Math.min(b.o, b.c) && r.shade === "dark_red");
        if (trappedRed) {
          const entry = b.c;
          const sl = b.l - tick;
          setups.push({
            strategy: "FBO",
            subtype: "FBO Long",
            i,
            t: b.t,
            dir: 1,
            entry,
            sl,
            zoneTop: swingLo,
            zoneBot: b.l,
            orderType: "market",
            waitRejection: false,
            color: COL_NEUTRAL,
          });
        }
      }
    }

    // ------------------------------------------------------------------ 6. Auction Imbalance (Stacked Diagonal Imbalances)
    if (inputs.enableImb !== false && fp.rows.length >= 4) {
      const imbRatio = inputs.imbRatio || 3.0;
      let buyStreak = 0, bestBuyStack = [], sellStreak = 0, bestSellStack = [];
      let curBuy = [], curSell = [];
      for (let rIdx = 0; rIdx < fp.rows.length; rIdx++) {
        const cur = fp.rows[rIdx];
        const below = rIdx > 0 ? fp.rows[rIdx - 1] : null;
        const above = rIdx + 1 < fp.rows.length ? fp.rows[rIdx + 1] : null;
        if (below && cur.buy > 0 && cur.buy >= imbRatio * Math.max(1, below.sell)) {
          curBuy.push(cur);
          if (curBuy.length > buyStreak) { buyStreak = curBuy.length; bestBuyStack = [...curBuy]; }
        } else {
          curBuy = [];
        }
        if (above && cur.sell > 0 && cur.sell >= imbRatio * Math.max(1, above.buy)) {
          curSell.push(cur);
          if (curSell.length > sellStreak) { sellStreak = curSell.length; bestSellStack = [...curSell]; }
        } else {
          curSell = [];
        }
      }

      if (buyStreak >= 3 && b.c > b.o && fp.barDelta > 0 && fp.barVol >= 1.25 * avgVol) {
        const zBot = bestBuyStack[0].bot, zTop = bestBuyStack[bestBuyStack.length - 1].top;
        const entry = (zBot + zTop) / 2;
        const sl = Math.min(b.l - tick, zBot - stepPts);
        setups.push({
          strategy: "IMB",
          subtype: `Imb Stack (${buyStreak}x)`,
          i,
          t: b.t,
          dir: 1,
          entry,
          sl,
          zoneTop: zTop,
          zoneBot: zBot,
          orderType: "limit",
          waitRejection: false,
          color: COL_LONG,
        });
      } else if (sellStreak >= 3 && b.c < b.o && fp.barDelta < 0 && fp.barVol >= 1.25 * avgVol) {
        const zBot = bestSellStack[0].bot, zTop = bestSellStack[bestSellStack.length - 1].top;
        const entry = (zBot + zTop) / 2;
        const sl = Math.max(b.h + tick, zTop + stepPts);
        setups.push({
          strategy: "IMB",
          subtype: `Imb Stack (${sellStreak}x)`,
          i,
          t: b.t,
          dir: -1,
          entry,
          sl,
          zoneTop: zTop,
          zoneBot: zBot,
          orderType: "limit",
          waitRejection: false,
          color: COL_SHORT,
        });
      }
    }
  }

  // Run outcome simulation for each setup
  for (const s of setups) {
    s.sim = simulateTrade(s, bars, s.i + 1, inputs.maxHoldBars || 36, tick);
  }
  return setups;
}

function renderSetupsToResult(setups, bars, inputs, tones) {
  const r = emptyResult();
  const own = (tone) => pick(inputs.colors, tones.findIndex(([c]) => c === tone));
  const kept = setups.slice(-(inputs.maxSetups || 80));
  const tfMs = bars.length > 1 ? Math.max(60000, bars[bars.length - 1].t - bars[bars.length - 2].t) : 300000;

  let wins = 0, losses = 0, be = 0, totalPts = 0, totalR = 0;

  for (const s of kept) {
    const sim = s.sim || {};
    if (sim.status === "win") { wins++; totalPts += sim.pts; totalR += sim.rMult; }
    else if (sim.status === "loss") { losses++; totalPts += sim.pts; totalR += sim.rMult; }
    else if (sim.status === "breakeven") { be++; totalPts += sim.pts; totalR += sim.rMult; }

    const tEnd = sim.tEnd || (bars[Math.min(bars.length - 1, s.i + 12)]?.t ?? s.t + 10 * tfMs);
    const col = own(s.color);
    const outcomeTag = sim.status === "win" ? `✓ +${sim.rMult.toFixed(1)}R (+${sim.pts.toFixed(1)}p)`
      : sim.status === "loss" ? `✗ ${sim.rMult.toFixed(1)}R (${sim.pts.toFixed(1)}p)`
      : sim.status === "breakeven" ? `= BE (1:1 hit)`
      : sim.status === "active" ? `● LIVE (${sim.rMult >= 0 ? "+" : ""}${sim.rMult.toFixed(1)}R)`
      : `○ ${sim.status || "pending"}`;

    if (inputs.showZones !== false) {
      r.shapes.push({
        kind: "rect",
        t: s.t,
        t2: tEnd,
        price: s.zoneTop,
        price2: s.zoneBot,
        color: fade(col, sim.status === "pending" || sim.status === "active" ? 24 : 14),
        stroke: fade(col, 65),
        width: 1,
        text: `${s.subtype} · ${outcomeTag}`,
        textColor: fade(col, 90),
        tooltip: `${s.subtype} (${s.dir > 0 ? "LONG" : "SHORT"})\nEntry: ${s.entry.toFixed(2)} | SL: ${s.sl.toFixed(2)}\nStatus: ${outcomeTag}`,
      });
    }

    if (inputs.showLabels !== false) {
      const b = bars[s.i];
      r.shapes.push({
        kind: "label",
        i: s.i,
        price: s.dir > 0 ? b.l : b.h,
        position: s.dir > 0 ? "below" : "above",
        text: `${s.subtype} ${s.dir > 0 ? "▲" : "▼"}`,
        textSize: 10,
        textColor: "theme:bg",
        background: fade(col, 88),
        tooltip: `${s.subtype} (${s.dir > 0 ? "LONG" : "SHORT"})\nEntry: ${s.entry.toFixed(2)} | SL: ${s.sl.toFixed(2)}\n${outcomeTag}`,
      });
    }

    if (inputs.showSlLines && (sim.status === "active" || sim.status === "win" || sim.status === "loss" || sim.status === "breakeven")) {
      r.shapes.push({
        kind: "line",
        t: s.t,
        t2: tEnd,
        price: s.sl,
        price2: s.sl,
        color: fade(own(COL_SHORT), 70),
        width: 1,
        dash: [4, 4],
      });
    }
  }

  const closedTrades = wins + losses + be;
  const winRate = closedTrades > 0 ? ((wins / closedTrades) * 100).toFixed(1) + "%" : "—";
  const winOrBeRate = closedTrades > 0 ? (((wins + be) / closedTrades) * 100).toFixed(1) + "%" : "—";
  const avgR = closedTrades > 0 ? (totalR / closedTrades).toFixed(2) + "R" : "—";

  if (inputs.showTable !== false) {
    r.table = {
      position: "top_right",
      rows: [
        ["Momentrade Stats", `${kept.length} setups`],
        ["Closed Trades", `${closedTrades} (${wins}W / ${losses}L / ${be}BE)`],
        ["Win Rate (Strict)", winRate],
        ["Win + 1:1 BE Rate", winOrBeRate],
        ["Net Points", (totalPts >= 0 ? "+" : "") + totalPts.toFixed(1)],
        ["Expectancy", avgR],
      ],
    };
  }
  r.status = `${closedTrades} trades · ${winRate} win (${winOrBeRate} w/ BE) · ${totalPts >= 0 ? "+" : ""}${totalPts.toFixed(1)} pts`;
  return r;
}

const STOP = [COL_SHORT, "Stop line"];
const LONG_SHORT = [[COL_LONG, "Long"], [COL_SHORT, "Short and stop line"]];
const ALL_TONES = [...LONG_SHORT, [COL_KAR, "Key auction reversal"], [COL_AD, "Range breakout"], [COL_UNWIND, "Delta unwinding"], [COL_NEUTRAL, "Failed breakout"]];

const COMMON_INPUTS = [
  inp.num("rowPoints", "Footprint row size in points (0 = Auto)", 0, { min: 0, max: 100, step: 0.25, group: "Footprint Grid" }),
  inp.num("darkRatio", "Dark pocket delta threshold (0-1)", 0.55, { min: 0.2, max: 0.95, step: 0.05, group: "Footprint Grid" }),
  inp.num("lightRatio", "Light exhaustion threshold (0-1)", 0.28, { min: 0.05, max: 0.6, step: 0.05, group: "Footprint Grid" }),
  inp.bool("showZones", "Show Pocket / Setup Zones", true, "Display"),
  inp.bool("showLabels", "Show Signal Badges", true, "Display"),
  inp.bool("showSlLines", "Show Initial SL Lines", true, "Display"),
  inp.bool("showTable", "Show Backtest Readout Table", true, "Display"),
  inp.num("maxSetups", "Max visible setups", 80, { min: 10, max: 500, step: 10, group: "Display" }),
  inp.num("calcBars", "Lookback bars", 3000, { min: 200, max: 20000, step: 200, group: "Display" }),
];

function makeSingleStrategyIndicator({ id, title, description, flag, tones, extraInputs = [] }) {
  return {
    id,
    title,
    group: "Order Flow",
    position: "overlay",
    needs: ["bars", "footprint"],
    description,
    inputs: [colorList(...tones), ...extraInputs, ...COMMON_INPUTS],
    compute: needing(flowMissing, ({ bars, inputs, tick, symbol }) => {
      const flags = {
        enableIdc: false,
        enableKar: false,
        enableAd: false,
        enableUnwind: false,
        enableFbo: false,
        enableImb: false,
        [flag]: true,
      };
      const setups = scanMomentradeSetups(bars, tick, symbol, { ...inputs, ...flags });
      return renderSetupsToResult(setups, bars, inputs, tones);
    }),
  };
}

export const mtIdc = makeSingleStrategyIndicator({
  id: "mt_idc",
  title: "MT - Initiative Drive (IDC)",
  flag: "enableIdc",
  tones: LONG_SHORT,
  description: "Momentrade Initiative Drive Candle (A-Type contrarian pocket, B-Type rejection pocket, and Multi-PP dark green/red setups) with 1:1 SL-to-cost and single-timeframe trailing.",
  extraInputs: [
    inp.num("idcBodyRatio", "Min body / range ratio", 0.68, { min: 0.4, max: 0.95, step: 0.02, group: "IDC Rules" }),
    inp.num("idcVolMult", "Min volume spike vs SMA(14)", 1.35, { min: 1.0, max: 4.0, step: 0.05, group: "IDC Rules" }),
    inp.num("idcMinAtr", "Min candle range (× ATR)", 1.2, { min: 0.5, max: 4.0, step: 0.1, group: "IDC Rules" }),
  ],
});

export const mtKar = makeSingleStrategyIndicator({
  id: "mt_kar",
  title: "MT - Key Auction Reversal (KAR)",
  flag: "enableKar",
  tones: [[COL_KAR, "Setups"], STOP],
  description: "Momentrade Key Auction Reversal (V-Bottom & Inverted-V Top): exact price-level matching of Dark Green accumulation and Dark Red distribution with light exhaustion at the extreme.",
});

export const mtRangeBreakout = makeSingleStrategyIndicator({
  id: "mt_ad_123",
  title: "MT - Range Breakout (A&D / 1-2-3)",
  flag: "enableAd",
  tones: [[COL_AD, "Setups"], STOP],
  description: "Momentrade Accumulation & Distribution (A&D) / 1-2-3 Range Breakout: overlapping consolidation + >=50% volume drop (absorption) + running Net Delta (CVD) directional breakout.",
});

export const mtDeltaUnwind = makeSingleStrategyIndicator({
  id: "mt_unwind",
  title: "MT - Delta Unwinding",
  flag: "enableUnwind",
  tones: [[COL_UNWIND, "Setups"], STOP],
  description: "Momentrade Delta Unwinding: detects when price retests an Initiative Drive (ID) HVN/Pocket and prints opposite dark delta at the HVN while breaking the pocket.",
});

export const mtFailedBreakout = makeSingleStrategyIndicator({
  id: "mt_fbo",
  title: "MT - Failed Breakout",
  flag: "enableFbo",
  tones: [[COL_NEUTRAL, "Setups"], STOP],
  description: "Momentrade Failed Breakout Strategy: high-volume sweep of a 10-bar swing high/low with trapped dark delta in the wick that closes back inside the range.",
});

export const mtAuctionImbalance = makeSingleStrategyIndicator({
  id: "mt_imbalance",
  title: "MT - Auction Imbalance",
  flag: "enableImb",
  tones: LONG_SHORT,
  description: "Momentrade Auction Imbalance Strategy: 3+ stacked diagonal footprint imbalances expanding with volume & delta, projecting a pullback entry zone.",
  extraInputs: [
    inp.num("imbRatio", "Diagonal imbalance ratio", 3.0, { min: 1.5, max: 10.0, step: 0.5, group: "Imbalance Rules" }),
  ],
});

export const mtCombined = {
  id: "mt_all",
  title: "MT - All Setups (Combined)",
  group: "Order Flow",
  position: "overlay",
  needs: ["bars", "footprint"],
  description: "All 6 Momentrade Order Flow & Footprint strategies in one combined overlay with individual strategy toggles and live RR readout table.",
  inputs: [
    colorList(...ALL_TONES),
    inp.bool("enableIdc", "1. Initiative Drive (IDC)", true, "Strategies"),
    inp.bool("enableKar", "2. Key Auction Reversal (KAR)", true, "Strategies"),
    inp.bool("enableAd", "3. Range Breakout (A&D / 1-2-3)", true, "Strategies"),
    inp.bool("enableUnwind", "4. Delta Unwinding", true, "Strategies"),
    inp.bool("enableFbo", "5. Failed Breakout (FBO)", true, "Strategies"),
    inp.bool("enableImb", "6. Auction Imbalance", true, "Strategies"),
    ...COMMON_INPUTS,
  ],
  compute: needing(flowMissing, ({ bars, inputs, tick, symbol }) => {
    const setups = scanMomentradeSetups(bars, tick, symbol, inputs);
    return renderSetupsToResult(setups, bars, inputs, ALL_TONES);
  }),
};

export const momentradeIndicators = [
  mtIdc,
  mtKar,
  mtRangeBreakout,
  mtDeltaUnwind,
  mtFailedBreakout,
  mtAuctionImbalance,
  mtCombined,
];
