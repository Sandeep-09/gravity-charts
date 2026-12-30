// Market structure drawn as shapes: Zig Zag and Pivot Points Standard.

import { pick } from "./lib/color.js";
import { emptyResult, inp } from "./lib/common.js";
import { fmtPrice, fmtSi, tickDecimals } from "./lib/format.js";
import { barInterval, DAY, periodEnd, periodId } from "./lib/session.js";

// ---------------------------------------------------------------- Zig Zag

/** Pivot high at bar j: strictly above the `half` bars before, at or above the `half` bars after. */
function isPivot(bars, j, half, high) {
  if (j - half < 0 || j + half >= bars.length) return false;
  const v = high ? bars[j].h : bars[j].l;
  for (let k = 1; k <= half; k++) {
    const l = high ? bars[j - k].h : bars[j - k].l;
    const r = high ? bars[j + k].h : bars[j + k].l;
    if (high ? !(v > l && v >= r) : !(v < l && v <= r)) return false;
  }
  return true;
}

export const zigzag = {
  id: "zigzag", title: "Zig Zag", group: "Structure", position: "overlay", needs: ["bars"], titleInputs: ["deviation", "depth"],
  inputs: [
    inp.colors(["#2962FF"], "Color"),
    inp.num("deviation", "Price Deviation for Reversals (%)", 5, { min: 0.00001, max: 100, step: 0.01 }),
    inp.num("depth", "Pivot Legs", 10, { min: 2, step: 1 }),
    inp.width(1, "Line Width"),
    inp.bool("projectPivots", "Calculate Projected Pivots", true),
    inp.bool("showPrice", "Display Reversal Price", true),
    inp.bool("showVolume", "Display Cumulative Volume", true),
    inp.bool("showChange", "Display Reversal Price Change", true),
    inp.select("changeMode", "Price Change As", "Absolute", ["Absolute", "Percent"]),
  ],
  compute({ bars, inputs, tick, symbol }) {
    const n = bars.length;
    const color = pick(inputs.colors, 0);
    const dev = inputs.deviation;
    const half = Math.max(Math.floor(inputs.depth / 2), 1);
    const dec = tickDecimals(tick);
    const cum = new Float64Array(n);
    for (let i = 0, acc = 0; i < n; i++) cum[i] = acc += Number.isFinite(bars[i].v) ? bars[i].v : 0;

    const text = (price, from, vol) => {
      const hasLeg = Number.isFinite(from);
      const priceText = price.toFixed(dec);
      let changeText = "";
      if (inputs.showChange && hasLeg) {
        const ch = price - from;
        changeText = inputs.changeMode === "Percent" ? `${ch > 0 ? "+" : ""}${((ch / from) * 100).toFixed(2)}%` : `${ch > 0 ? "+" : ""}${ch.toFixed(dec)}`;
      }
      const volText = inputs.showVolume && hasLeg && vol > 0 ? fmtSi(vol, 2) : "";
      const head = (inputs.showPrice ? priceText : "") + (changeText ? (inputs.showPrice ? " (" : "(") + changeText + ")" : "");
      return head + (volText ? (head ? "  " : "") + volText : "");
    };

    const legs = []; // {i, price, i2, price2, dash}
    const labels = []; // {i, price, dir, text}
    let lastDir = 0, lastPrice = NaN, lastBar = -1, prevPrice = NaN, prevBar = -1;

    for (let i = 0; i < n; i++) {
      const j = i - half;
      if (j < half) continue;
      const ph = isPivot(bars, j, half, true) ? bars[j].h : NaN;
      const pl = isPivot(bars, j, half, false) ? bars[j].l : NaN;
      // The side opposite to the last pivot first, so an outside bar reverses before it extends.
      for (let side = 0; side < 2; side++) {
        const candHigh = side === 0 ? lastDir !== 1 : lastDir === 1;
        const cand = candHigh ? ph : pl;
        if (Number.isNaN(cand)) continue;
        const dir = candHigh ? 1 : -1;
        if (lastDir === 0) {
          lastDir = dir; lastPrice = cand; lastBar = j;
          labels.push({ i: j, price: cand, dir, text: text(cand, NaN, NaN) });
        } else if (dir === lastDir) {
          if ((dir === 1 && cand > lastPrice) || (dir === -1 && cand < lastPrice)) {
            lastPrice = cand; lastBar = j;
            if (legs.length) { legs[legs.length - 1].i2 = j; legs[legs.length - 1].price2 = cand; }
            const lb = labels[labels.length - 1];
            lb.i = j; lb.price = cand;
            lb.text = text(cand, prevPrice, prevBar >= 0 ? cum[j] - cum[prevBar] : NaN);
          }
        } else if ((Math.abs(cand - lastPrice) / lastPrice) * 100 >= dev) {
          prevPrice = lastPrice; prevBar = lastBar;
          lastDir = dir; lastPrice = cand; lastBar = j;
          legs.push({ i: prevBar, price: prevPrice, i2: j, price2: cand, dash: false });
          labels.push({ i: j, price: cand, dir, text: text(cand, prevPrice, cum[j] - cum[prevBar]) });
          if (legs.length > 240) legs.shift();
          if (labels.length > 241) labels.shift();
        }
      }
    }

    // Projected pivots: the newest leg follows a fresh extreme, and an unconfirmed reversal past the
    // deviation shows as a dashed leg.
    const last = n - 1;
    if (inputs.projectPivots && lastDir !== 0 && last > lastBar) {
      let ext = NaN, extBar = -1;
      for (let k = lastBar + 1; k <= last; k++) {
        const v = lastDir === 1 ? bars[k].h : bars[k].l;
        if (Number.isNaN(ext) || (lastDir === 1 ? v >= ext : v <= ext)) { ext = v; extBar = k; }
      }
      const moved = lastDir === 1 ? ext > lastPrice : ext < lastPrice;
      const tipPrice = moved ? ext : lastPrice;
      const tipBar = moved ? extBar : lastBar;
      if (moved) {
        if (legs.length) Object.assign(legs[legs.length - 1], { i2: extBar, price2: ext, dash: true });
        const lb = labels[labels.length - 1];
        lb.i = extBar; lb.price = ext;
        lb.text = text(ext, prevPrice, prevBar >= 0 ? cum[extBar] - cum[prevBar] : NaN);
      }
      if (last > tipBar) {
        let rev = NaN, revBar = -1;
        for (let k = tipBar + 1; k <= last; k++) {
          const v = lastDir === 1 ? bars[k].l : bars[k].h;
          if (Number.isNaN(rev) || (lastDir === 1 ? v <= rev : v >= rev)) { rev = v; revBar = k; }
        }
        if ((Math.abs(rev - tipPrice) / tipPrice) * 100 >= dev) {
          legs.push({ i: tipBar, price: tipPrice, i2: revBar, price2: rev, dash: true });
          labels.push({ i: revBar, price: rev, dir: -lastDir, text: text(rev, tipPrice, cum[revBar] - cum[tipBar]) });
        }
      }
    }

    const r = emptyResult();
    for (const g of legs) {
      r.shapes.push({ kind: "line", i: g.i, t: bars[g.i].t, price: g.price, i2: g.i2, t2: bars[g.i2].t, price2: g.price2, color, width: inputs.width, dash: g.dash });
    }
    for (const l of labels) {
      if (!l.text) continue;
      r.shapes.push({ kind: "label", i: l.i, t: bars[l.i].t, price: l.price, text: l.text, color, size: 11, position: l.dir === 1 ? "above" : "below" });
    }
    return r;
  },
};

// ---------------------------------------------------------------- Pivot Points Standard

/** The ladder for one period from the prior period's H, L, C (and O), plus the current open for Woodie. */
export function pivotLevels(type, H, L, C, O, openNow) {
  const rng = H - L;
  const v = {};
  if (type === "Fibonacci") {
    const p = (H + L + C) / 3;
    Object.assign(v, { P: p, R1: p + rng * 0.382, S1: p - rng * 0.382, R2: p + rng * 0.618, S2: p - rng * 0.618, R3: p + rng, S3: p - rng });
  } else if (type === "Woodie") {
    const p = (H + L + 2 * openNow) / 4;
    const r3 = H + 2 * (p - L);
    const s3 = L - 2 * (H - p);
    Object.assign(v, { P: p, R1: p * 2 - L, S1: p * 2 - H, R2: p + rng, S2: p - rng, R3: r3, S3: s3, R4: r3 + rng, S4: s3 - rng });
  } else if (type === "Classic") {
    const p = (H + L + C) / 3;
    Object.assign(v, { P: p, R1: p * 2 - L, S1: p * 2 - H, R2: p + rng, S2: p - rng, R3: p + 2 * rng, S3: p - 2 * rng, R4: p + 3 * rng, S4: p - 3 * rng });
  } else if (type === "DeMark") {
    const x = O === C ? H + L + 2 * C : C > O ? 2 * H + L + C : 2 * L + H + C;
    Object.assign(v, { P: x / 4, R1: x / 2 - L, S1: x / 2 - H });
  } else if (type === "Camarilla") {
    const r5 = (H / L) * C;
    Object.assign(v, {
      P: (H + L + C) / 3, R1: C + (rng * 1.1) / 12, S1: C - (rng * 1.1) / 12, R2: C + (rng * 1.1) / 6, S2: C - (rng * 1.1) / 6,
      R3: C + (rng * 1.1) / 4, S3: C - (rng * 1.1) / 4, R4: C + (rng * 1.1) / 2, S4: C - (rng * 1.1) / 2, R5: r5, S5: C - (r5 - C),
    });
  } else {
    const p = (H + L + C) / 3;
    Object.assign(v, {
      P: p, R1: p * 2 - L, S1: p * 2 - H, R2: p + rng, S2: p - rng, R3: p * 2 + (H - 2 * L), S3: p * 2 - (2 * H - L),
      R4: p * 3 + (H - 3 * L), S4: p * 3 - (3 * H - L), R5: p * 4 + (H - 4 * L), S5: p * 4 - (4 * H - L),
    });
  }
  return v;
}

const PIVOT_ANCHOR = { Daily: "session", Weekly: "week", Monthly: "month", Quarterly: "quarter", Yearly: "year" };
const LEVEL_ORDER = ["P", "R1", "S1", "R2", "S2", "R3", "S3", "R4", "S4", "R5", "S5"];

function pivotPeriods(bars, anchor, symbol) {
  const periods = [];
  let cur = null;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const id = periodId(b.t, anchor, symbol);
    if (!cur || cur.id !== id) {
      cur = { id, first: i, last: i, o: b.o, h: b.h, l: b.l, c: b.c, t: b.t };
      periods.push(cur);
    } else {
      cur.last = i;
      if (b.h > cur.h) cur.h = b.h;
      if (b.l < cur.l) cur.l = b.l;
      cur.c = b.c;
    }
  }
  return periods;
}

export const pivots = {
  id: "pivots", title: "Pivot Points Standard", group: "Structure", position: "overlay", needs: ["bars"], titleInputs: ["pivotType", "pivotTimeframe"],
  inputs: [
    inp.colors(["#FB8C00", "#EF5350", "#26A69A"], "Color"),
    inp.select("pivotSource", "Price history", "Chart bars", ["Chart bars", "Recorded daily candles"]),
    inp.select("pivotType", "Type", "Traditional", ["Traditional", "Fibonacci", "Woodie", "Classic", "DeMark", "Camarilla"]),
    inp.select("pivotTimeframe", "Pivots Timeframe", "Auto", ["Auto", "Daily", "Weekly", "Monthly", "Quarterly", "Yearly"]),
    inp.num("pivotsBack", "Number of Pivots Back", 15, { min: 1, max: 40, step: 1 }),
    inp.bool("showLabels", "Show Labels", true, "Labels"), inp.bool("showPrices", "Show Prices", true, "Labels"),
    inp.select("labelsPosition", "Labels Position", "Left", ["Left", "Right"], "Labels"),
    { ...inp.width(1, "Line Width"), group: "Levels" },
    inp.bool("showP", "P", true, "Levels"), inp.bool("showTier1", "R1 / S1", true, "Levels"), inp.bool("showTier2", "R2 / S2", true, "Levels"),
    inp.bool("showTier3", "R3 / S3", true, "Levels"), inp.bool("showTier4", "R4 / S4", true, "Levels"), inp.bool("showTier5", "R5 / S5", true, "Levels"),
  ],
  compute({ bars, inputs, tick, symbol, dailyBars }) {
    const r = emptyResult();
    const n = bars.length;
    if (!n) return r;
    let anchor = PIVOT_ANCHOR[inputs.pivotTimeframe];
    if (!anchor) {
      const iv = barInterval(bars);
      anchor = iv <= 15 * 60000 ? "session" : iv < DAY ? "week" : iv < 7 * DAY ? "month" : "year";
    }
    const periods = pivotPeriods(bars, anchor, symbol);
    const daily = inputs.pivotSource === 'Recorded daily candles';
    const history = daily ? pivotPeriods(dailyBars || [], anchor, symbol) : periods;
    const indexByPeriod = new Map(history.map((p, i) => [p.id, i]));
    const shows = { P: inputs.showP, 1: inputs.showTier1, 2: inputs.showTier2, 3: inputs.showTier3, 4: inputs.showTier4, 5: inputs.showTier5 };
    const pColor = pick(inputs.colors, 0);
    const rColor = pick(inputs.colors, 1);
    const sColor = pick(inputs.colors, 2);
    const keep = Math.min(Math.max(inputs.pivotsBack, 1), 40);
    const from = Math.max(0, periods.length - keep);
    for (let k = from; k < periods.length; k++) {
      const per = periods[k];
      const index = indexByPeriod.get(per.id);
      // A bounded daily history can begin partway through a week, month or year.
      if (index == null || index < 1 || (daily && anchor !== 'session' && index === 1)) continue;
      const prior = history[index - 1];
      const lv = pivotLevels(inputs.pivotType, prior.h, prior.l, prior.c, prior.o, history[index].o);
      const t2 = periodEnd(per.t, anchor, symbol);
      for (const name of LEVEL_ORDER) {
        const value = lv[name];
        if (!Number.isFinite(value)) continue;
        if (!(name === "P" ? shows.P : shows[name[1]])) continue;
        const color = name === "P" ? pColor : name[0] === "R" ? rColor : sColor;
        r.shapes.push({ kind: "line", i: per.first, t: bars[per.first].t, price: value, i2: per.last, t2, price2: value, color, width: inputs.width, dash: false, extend: k === periods.length - 1 });
        if (inputs.showLabels || inputs.showPrices) {
          const txt = (inputs.showLabels ? name : "") + (inputs.showLabels && inputs.showPrices ? " " : "") + (inputs.showPrices ? fmtPrice(value, tick) : "");
          const left = inputs.labelsPosition === "Left";
          r.shapes.push({ kind: "label", i: left ? per.first : per.last, t: left ? bars[per.first].t : t2, price: value, text: txt, color, size: 11, position: left ? "left" : "right" });
        }
      }
    }
    if (daily && !r.shapes.length) r.status = 'Prior recorded period unavailable';
    return r;
  },
};
