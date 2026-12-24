// The hub's table of the gated parts of the app (`PRODUCT_FEATURES`, pill/crates/proto/src/features.rs), read from its
// source: each part's id and stage, in order. For the tests that hold the app's copy, and a real hub's word, to it.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const FEATURES_RS = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../crates/proto/src/features.rs"), "utf8");

const STAGE = { hidden: "Hidden", redpill: "Redpill", stable: "Stable" };

/** `[{ id, stage }]`, `stage` one of `Hidden`, `Redpill` and `Stable`. An entry written in no way known here throws. */
export function hubTable(rust = FEATURES_RS) {
  const table = /pub const PRODUCT_FEATURES: &\[ProductFeature\] = &\[([\s\S]*?)\n\];/.exec(rust)?.[1];
  assert.ok(table, "PRODUCT_FEATURES in features.rs");
  const code = table.replace(/^\s*\/\/.*$/gm, "");
  const entries = [...code.matchAll(/^    (?:(hidden|redpill|stable)\(\s*"([^"]+)"|ProductFeature\s*\{\s*id:\s*"([^"]+)",\s*stage:\s*FeatureStage::(\w+))/gm)].map((m) => ({ id: m[2] ?? m[3], stage: m[1] ? STAGE[m[1]] : m[4] }));
  assert.equal(entries.length, [...code.matchAll(/^    \S.*[({]/gm)].length, "each entry of the table is read");
  return entries;
}

/** What a hub says of the parts at these stages (`feat:<id>`), in the table's order. */
export const saidAt = (...stages) => hubTable().filter((f) => stages.includes(f.stage)).map((f) => `feat:${f.id}`);
