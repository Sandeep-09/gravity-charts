// What a result shape must carry for web/src/chart/indicators.js to place it on the chart.
// A shape is anchored either by bar index (i / i2) or by bar time (t / t2, ms), always inside the loaded bars.
// Rect zones are only ever placed by time; an absent t2 means "extends to the right edge".
import assert from "node:assert/strict";

export function assertShape(s, bars) {
  const what = `${s.kind} shape`;
  const first = bars[0].t, last = bars[bars.length - 1].t;
  const index = (v, name) => assert.ok(Number.isInteger(v) && v >= 0 && v < bars.length, `${what} index ${name}=${v}`);
  const time = (v, name) => assert.ok(Number.isFinite(v) && v >= first && v <= last, `${what} time ${name}=${v}`);
  const byIndex = s.i !== undefined;

  assert.ok(Number.isFinite(s.price), `${what} price`);
  if (byIndex) index(s.i, "i");
  if (s.kind === "rect" || !byIndex) time(s.t, "t");
  if (s.kind === "rect") {
    assert.ok(Number.isFinite(s.price2), `${what} price2`);
    if (s.t2 != null) { time(s.t2, "t2"); assert.ok(s.t2 >= s.t, `${what} ends before it starts`); }
  }
  if (s.kind === "line") {
    assert.ok(Number.isFinite(s.price2), `${what} price2`);
    if (byIndex) assert.ok(Number.isInteger(s.i2), `${what} index i2=${s.i2}`);
    else { time(s.t2, "t2"); assert.ok(s.t2 >= s.t, `${what} ends before it starts`); }
  }
}
