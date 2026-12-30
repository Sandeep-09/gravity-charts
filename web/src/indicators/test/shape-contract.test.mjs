import test from "node:test";
import assert from "node:assert/strict";
import { assertShape } from "./shape-contract.mjs";

const bars = [0, 1, 2, 3].map((i) => ({ t: 1000 + i * 60 }));
const ok = (s) => assert.doesNotThrow(() => assertShape(s, bars), JSON.stringify(s));
const bad = (s) => assert.throws(() => assertShape(s, bars), assert.AssertionError, JSON.stringify(s));

test("index and in-range time anchors are accepted", () => {
  ok({ kind: "label", i: 0, price: 1 });
  ok({ kind: "circle", t: 1060, price: 1 });
  ok({ kind: "line", i: 0, i2: 3, price: 1, price2: 2 });
  ok({ kind: "line", t: 1000, t2: 1180, price: 1, price2: 1 });
  ok({ kind: "rect", t: 1000, t2: 1180, price: 2, price2: 1 });
  ok({ kind: "rect", t: 1000, t2: null, price: 2, price2: 1 });
});

test("missing, non-finite, out-of-range and reversed anchors are rejected", () => {
  for (const kind of ["label", "circle", "square", "triangle-up", "triangle-down"]) {
    for (const anchor of [{}, { t: NaN }, { t: 999 }, { t: 1181 }, { i: -1 }, { i: 4 }, { i: 1.5 }, { i: null }, { i: 9, t: 1000 }]) bad({ kind, price: 1, ...anchor });
  }
  bad({ kind: "label", i: 0, price: NaN });
  bad({ kind: "line", t: 1000, price: 1, price2: 1 });
  bad({ kind: "line", t: 1120, t2: 1060, price: 1, price2: 1 });
  bad({ kind: "line", t: 1000, t2: 1181, price: 1, price2: 1 });
  bad({ kind: "line", i: 0, t2: 1060, price: 1, price2: 1 });
  bad({ kind: "line", t: 1000, t2: 1060, price: 1 });
  bad({ kind: "rect", i: 0, price: 2, price2: 1 }); // the renderer ignores i on rects
  bad({ kind: "rect", t: 1000, price: 2 });
  bad({ kind: "rect", t: 1120, t2: 1060, price: 2, price2: 1 });
  bad({ kind: "rect", t: 1000, t2: 5000, price: 2, price2: 1 });
});
