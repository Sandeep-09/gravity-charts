// W3 macro / positioning indicators: Cboe volatility index, CFTC net positions, open interest and a
// FRED economic series. Data arrives through the server's /api/ext/* proxies (cached on disk) and is
// mapped onto the chart's bars by observation date. Without a source the indicator says so instead
// of drawing a flat line.
import { pick } from "./lib/color.js";
import { emptyResult, inp, line, noteBox } from "./lib/common.js";
import { colorList } from "./tone.js";
import { nan, sma } from "./lib/math.js";
import { cotSeries, fredSeries, volIndexSeries } from "./parity-live.js";

/** Value of the newest observation at or before each bar time (step series). */
export function mapObservations(bars, points) {
  const out = nan(bars.length);
  if (!Array.isArray(points) || !points.length) return out;
  points = points.filter(p => Array.isArray(p) && Number.isFinite(p[0])).slice().sort((a, b) => a[0] - b[0]);
  let j = 0, value = NaN;
  for (let i = 0; i < bars.length; i++) {
    while (j < points.length && points[j][0] <= bars[i].t) { value = Number.isFinite(points[j][1]) ? points[j][1] : NaN; j++; }
    out[i] = value;
  }
  return out;
}

function rootOf(symbol) {
  return /^NQ/.test(symbol || "") ? "NQ" : /^GC/.test(symbol || "") ? "GC" : String(symbol || "").replace(/[FGHJKMNQUVXZ]\d{1,2}$/, "");
}

const VOL = { NQ: "VXN", GC: "GVZ" };

export const volatilityIndex = {
  id: "volindex", title: "Volatility Index", group: "Volatility", position: "pane", needs: ["bars", "external"],
  titleInputs: ["series"],
  description: "Cboe's daily volatility index for the underlying: VXN for the Nasdaq-100 and GVZ for gold. The server caches the public daily CSV for six hours; no value is invented when the feed is unavailable.",
  inputs: [
    inp.select("series", "Index", "Auto", ["Auto", "VXN", "GVZ"], "Source"),
    colorList(["theme:line7", "Index"], ["theme:line1", "Average"]),
    inp.width(),
    inp.num("length", "Average length", 20, { min: 2, max: 200, step: 1, group: "Display" }),
    inp.bool("showMA", "Average line", true, "Display"),
  ],
  compute({ bars, inputs, symbol, ext }) {
    const r = emptyResult();
    const root = rootOf(symbol);
    const wanted = inputs.series === "Auto" ? VOL[root] : inputs.series;
    if (!wanted) {
      r.status = "Volatility index unsupported for this symbol";
      return noteBox(r, "Volatility Index", r.status);
    }
    const source = ext?.volindex ? { status: ext.volindex.status || "ready", value: ext.volindex } : volIndexSeries(wanted === 'GVZ' ? 'GC' : 'NQ');
    const data = source?.value;
    if (source?.status !== "ready" || !data || data.status !== "ready" || !Array.isArray(data.points) || !data.points.length) {
      r.status = source?.status === "loading" || data?.status === "loading" ? `Loading ${wanted} history` : `${wanted} history unavailable`;
      return noteBox(r, "Volatility Index", r.status);
    }
    const values = mapObservations(bars, data.points);
    r.plots.push(line("index", data.series || wanted, values, pick(inputs.colors, 0), inputs.width, { priceLabel: false }));
    if (inputs.showMA) r.plots.push(line("ma", "Average", sma(values, Math.round(inputs.length)), pick(inputs.colors, 1), inputs.width + 0.5, { priceLabel: false }));
    r.status = `Cboe ${data.series || wanted} · daily · ${data.points.length} sessions`;
    return r;
  },
};

export const cotNetPosition = {
  id: "cot", title: "CFTC COT Net Position", group: "Institutional", position: "pane", needs: ["bars", "external"],
  titleInputs: ["weeks"],
  description: "CFTC Commitments of Traders, legacy futures-only, once a week: non-commercial net, commercial net and total open interest. The report date is placed on the chart; it is not the release time.",
  inputs: [
    inp.num("weeks", "Weeks shown", 52, { min: 4, max: 260, step: 4, group: "Range" }),
    colorList(["theme:line7", "Non-commercial net"], ["theme:line1", "Commercial net"], ["theme:line2", "Open interest"]),
    inp.width(),
    inp.bool("showNonComm", "Non-commercial net", true, "Series"),
    inp.bool("showComm", "Commercial net", true, "Series"),
    inp.bool("showOI", "Open interest", true, "Series"),
  ],
  compute({ bars, inputs, symbol, ext }) {
    const r = emptyResult();
    const source = ext?.cot ? { status: ext.cot.status || "ready", value: ext.cot } : cotSeries(symbol);
    const data = source?.value;
    if (source?.status !== "ready" || !data || data.status !== "ready" || !Array.isArray(data.points) || !data.points.length) {
      r.status = source?.status === "loading" || data?.status === "loading" ? "Loading CFTC report" : "CFTC report unavailable for this symbol";
      return noteBox(r, "CFTC COT", r.status);
    }
    const pts = data.points.slice(-Math.max(4, Math.round(inputs.weeks)));
    const nonComm = mapObservations(bars, pts.map(p => [p[0], p[1]]));
    const comm = mapObservations(bars, pts.map(p => [p[0], p[2]]));
    const oi = mapObservations(bars, pts.map(p => [p[0], p[3]]));
    if (inputs.showNonComm) r.plots.push(line("noncomm", "Non-commercial net", nonComm, pick(inputs.colors, 0), inputs.width));
    if (inputs.showComm) r.plots.push(line("comm", "Commercial net", comm, pick(inputs.colors, 1), inputs.width));
    if (inputs.showOI) r.plots.push(line("oi", "Open interest", oi, pick(inputs.colors, 2), Math.max(1, inputs.width - 0.5)));
    r.levels.push({ value: 0, color: "theme:muted/50", dash: true });
    const last = pts[pts.length - 1];
    r.status = `CFTC legacy futures-only · ${new Date(last[0]).toISOString().slice(0, 10)}`;
    return r;
  },
};

/** Weekly total open interest from the CFTC report (`Open_Interest_All`, the fourth value of a point). */
export const openInterest = {
  id: "openinterest", title: "Open Interest", group: "Order Flow", position: "pane", needs: ["bars", "external"],
  description: "Total futures open interest from the CFTC Commitments of Traders report, all expiries combined. It is counted once a week, normally on Tuesday, and published days later, so it is not live or daily. Each value starts at its report date, not its release time. Available for NQ and GC.",
  inputs: [
    colorList(["theme:line2", "Open interest"]),
    inp.width(),
  ],
  compute({ bars, inputs, ext, symbol }) {
    const r = emptyResult();
    const source = ext?.cot ? { status: ext.cot.status || "ready", value: ext.cot } : cotSeries(symbol);
    const data = source?.value;
    const points = source?.status === "ready" && data?.status === "ready" && Array.isArray(data.points)
      ? data.points.filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[3])).map(p => [p[0], p[3]])
      : [];
    if (!points.length) {
      r.status = source?.status === "loading" || data?.status === "loading" ? "Loading weekly CFTC open interest"
        : data?.status === "unsupported" ? "Open interest unavailable for this symbol" : "Weekly CFTC open interest unavailable";
      return noteBox(r, "Open Interest", r.status);
    }
    const values = mapObservations(bars, points);
    r.plots.push(line("oi", "Open interest (weekly CFTC)", values, pick(inputs.colors, 0), inputs.width, { type: "step", priceLabel: false }));
    const asOf = Math.max(...points.map(p => p[0]));
    r.status = `Weekly CFTC open interest · as of ${new Date(asOf).toISOString().slice(0, 10)}`;
    return r;
  },
};

const FRED_SERIES = [
  "DGS10", "DGS2", "DGS30", "T10Y2Y", "FEDFUNDS", "CPIAUCSL", "CPILFESL", "PCEPILFE",
  "UNRATE", "PAYEMS", "GDPC1", "INDPRO", "DCOILWTICO", "DTWEXBGS", "VIXCLS", "SP500", "NASDAQCOM",
];

export const economicSeries = {
  id: "economic", title: "Economic Series", group: "Macro", position: "pane", needs: ["bars", "external"],
  titleInputs: ["series"],
  description: "A FRED series plotted over the chart by observation date. The server uses FRED's public CSV endpoint and caches it for a day; no API key is required.",
  inputs: [
    inp.select("series", "FRED series", "DGS10", FRED_SERIES, "Source"),
    inp.select("mode", "Transform", "Level", ["Level", "Change", "Percent change"], "Source"),
    colorList(["theme:line1", "Series"], ["theme:line2", "Average"]),
    inp.width(),
    inp.num("length", "Average length", 20, { min: 2, max: 200, step: 1, group: "Display" }),
    inp.bool("showMA", "Average line", true, "Display"),
  ],
  compute({ bars, inputs, ext }) {
    const r = emptyResult();
    const id = inputs.series;
    const injected = ext?.fred?.[id];
    const source = injected ? { status: injected.status || "ready", value: injected } : fredSeries(id);
    const data = source?.value;
    if (source?.status !== "ready" || !data || data.status !== "ready" || !Array.isArray(data.points) || !data.points.length) {
      r.status = source?.status === "loading" || data?.status === "loading" ? `Loading FRED ${id}` : `FRED ${id} unavailable`;
      return noteBox(r, `FRED ${id}`, r.status);
    }
    const raw = data.points;
    let pts = raw;
    if (inputs.mode !== "Level") {
      pts = [];
      for (let i = 1; i < raw.length; i++) {
        const prev = raw[i - 1][1], cur = raw[i][1];
        if (!Number.isFinite(prev) || !Number.isFinite(cur) || (inputs.mode === "Percent change" && prev === 0)) continue;
        pts.push([raw[i][0], inputs.mode === "Percent change" ? ((cur / prev) - 1) * 100 : cur - prev]);
      }
    }
    const values = mapObservations(bars, pts);
    r.plots.push(line(id, id, values, pick(inputs.colors, 0), inputs.width, { priceLabel: false, type: "step" }));
    if (inputs.showMA) r.plots.push(line("ma", "Average", sma(values, Math.round(inputs.length)), pick(inputs.colors, 1), inputs.width + 0.5, { priceLabel: false }));
    r.levels.push({ value: 0, color: "theme:muted/45", dash: true });
    r.status = `FRED ${id} · ${data.points.length} observations`;
    return r;
  },
};
export const extParityIndicators = [volatilityIndex, cotNetPosition, openInterest, economicSeries];
