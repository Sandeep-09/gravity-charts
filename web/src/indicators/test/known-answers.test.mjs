// Known-answer checks against independent implementations (see fixtures/make-known-answers.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { INDICATORS } from "../index.js";

const fx = JSON.parse(readFileSync(new URL("./fixtures/known-answers.json", import.meta.url)));
const bars = fx.bars.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v, bv: v / 2, sv: v / 2, n: 1 }));
const E = fx.expected;
const n = bars.length;
const run = (id, inputs = {}) => INDICATORS[id].compute({ bars, inputs, tick: 0.25, symbol: "NQZ6" });
const plot = (res, id) => {
  const p = res.plots.find((x) => x.id === id);
  assert.ok(p, `plot ${id}`);
  return p.values;
};

/** Every bar the reference defines must match within eps; our warm-up must not start later. */
function match(name, mine, ref, eps = 1e-8, { from = 0, abs = false } = {}) {
  let checked = 0;
  for (let i = from; i < n; i++) {
    if (ref[i] === null) continue;
    assert.ok(Number.isFinite(mine[i]), `${name}[${i}]: expected ${ref[i]}, got ${mine[i]}`);
    assert.ok(Math.abs(mine[i] - ref[i]) <= (abs ? eps : eps * Math.max(1, Math.abs(ref[i]))), `${name}[${i}]: expected ${ref[i]}, got ${mine[i]}`);
    checked++;
  }
  assert.ok(checked > (n - from) / 2, `${name}: only ${checked} values compared`);
}

test("SMA / EMA", () => {
  match("sma", plot(run("sma"), "sma"), E.sma9);
  match("ema", plot(run("ema"), "ema"), E.ema9);
});

test("RSI (library rounds to 2 decimals)", () => {
  match("rsi", plot(run("rsi"), "rsi"), E.rsi14, 0.0051, { abs: true });
});

test("MACD", () => {
  const r = run("macd");
  match("macd", plot(r, "macd"), E.macd);
  match("signal", plot(r, "signal"), E.macdSignal);
  match("hist", plot(r, "histogram"), E.macdHist);
});

test("Bollinger Bands", () => {
  const r = run("bb");
  match("upper", plot(r, "upper"), E.bbUpper);
  match("basis", plot(r, "basis"), E.bbMiddle);
  match("lower", plot(r, "lower"), E.bbLower);
});

test("ATR (TradingView convention) and convergence with the library's ATR", () => {
  const a = plot(run("atr"), "atr");
  match("atr", a, E.atr14);
  // the library drops bar 0's true range; Wilder smoothing forgets it after ~300 bars
  match("atr~library", a, E.atr14Library, 1e-6, { from: 300 });
});

test("Stochastic", () => {
  const r = run("stoch");
  match("k", plot(r, "k"), E.stochK);
  match("d", plot(r, "d"), E.stochD);
});

test("CCI", () => match("cci", plot(run("cci"), "cci"), E.cci20));
test("MFI", () => match("mfi", plot(run("mfi"), "mfi"), E.mfi14));

test("OBV", () => {
  // the library starts at bar 1; compare bar-to-bar changes
  const o = plot(run("obv"), "obv");
  const ref = E.obv;
  for (let i = 2; i < n; i++) assert.equal(o[i] - o[i - 1], ref[i] - ref[i - 1], `obv step ${i}`);
});

test("ADX / +DI / -DI", () => {
  const r = run("adx");
  match("adx", plot(r, "adx"), E.adx14);
  match("+di", plot(r, "plusDi"), E.pdi14);
  match("-di", plot(r, "minusDi"), E.mdi14);
});

// The library's PSAR clamps to the prior two bars before its reversal test, TradingView after, so
// the two paths drift apart after the first such bar; the Pine transcription is the reference here.
test("Parabolic SAR (TradingView ta.sar)", () => {
  match("psar", plot(run("psar"), "psar"), E.psar);
});

test("Supertrend (TradingView ta.supertrend)", () => {
  const r = run("supertrend");
  const up = plot(r, "up");
  const dn = plot(r, "down");
  for (let i = 0; i < n; i++) {
    if (E.supertrend[i] === null) { assert.ok(Number.isNaN(up[i]) && Number.isNaN(dn[i])); continue; }
    const mine = E.supertrendDir[i] === -1 ? up[i] : dn[i];
    const other = E.supertrendDir[i] === -1 ? dn[i] : up[i];
    assert.ok(Math.abs(mine - E.supertrend[i]) < 1e-8, `supertrend[${i}]`);
    assert.ok(Number.isNaN(other), `supertrend[${i}] drawn on one side only`);
  }
});

test("Ichimoku: tenkan, kijun, displaced spans and projection", () => {
  const r = run("ichimoku");
  match("tenkan", plot(r, "tenkan"), E.ichiConversion);
  match("kijun", plot(r, "kijun"), E.ichiBase);
  const shift = 25; // displacement 26: the current bar counts as the first
  const a = r.plots.find((p) => p.id === "spanA");
  const b = r.plots.find((p) => p.id === "spanB");
  for (let i = 0; i < n; i++) {
    if (E.ichiLeadA[i] === null) continue;
    const ma = i + shift < n ? a.values[i + shift] : a.ext[i + shift - n];
    const mb = i + shift < n ? b.values[i + shift] : b.ext[i + shift - n];
    assert.ok(Math.abs(ma - E.ichiLeadA[i]) < 1e-8, `spanA lead ${i}`);
    assert.ok(Math.abs(mb - E.ichiLeadB[i]) < 1e-8, `spanB lead ${i}`);
  }
  const chikou = plot(r, "chikou");
  assert.equal(chikou[0], bars[shift].c);
  assert.ok(Number.isNaN(chikou[n - 1]));
});
