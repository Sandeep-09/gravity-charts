// D06 profile fixtures include the added profile fields, dated NSE close and recorded footprint volume.
// Moving indicator colours to theme roles changed no number, no signal and no colour the user had picked.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { INDICATORS } from "../index.js";
import { charts, digest } from "./output-digest.mjs";

const recorded = JSON.parse(readFileSync(new URL("./fixtures/output-unchanged.json", import.meta.url), "utf8"));
const all = charts(), byId = Map.groupBy(recorded, (x) => x[0]);

for (const [id, cases] of byId) {
  test(`${id}: same numbers, signals and custom colours as before theme roles`, () => {
    assert.ok(INDICATORS[id], "still registered");
    for (const [, inputs, cme, nse] of cases) {
      assert.deepEqual(digest(id, inputs, all.cme), cme, `CME chart, ${JSON.stringify(inputs)}`);
      assert.deepEqual(digest(id, inputs, all.nse), nse, `NSE chart, ${JSON.stringify(inputs)}`);
    }
  });
}
