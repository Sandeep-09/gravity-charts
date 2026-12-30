// Records what every indicator returns now: node test/fixtures/make-output-unchanged.mjs
// Run it only for an intended change to a calculation, and say so in the commit.
import { writeFileSync } from "node:fs";
import { INDICATORS } from "../../index.js";
import { charts, digest, inputSets } from "../output-digest.mjs";

const all = charts(), out = [];
for (const [id, def] of Object.entries(INDICATORS)) for (const inputs of inputSets(def)) {
  out.push([id, inputs, digest(id, inputs, all.cme), digest(id, inputs, all.nse)]);
}
writeFileSync(new URL("./output-unchanged.json", import.meta.url), "[\n" + out.map((x) => JSON.stringify(x)).join(",\n") + "\n]\n");
console.log(`${out.length} recorded`);
