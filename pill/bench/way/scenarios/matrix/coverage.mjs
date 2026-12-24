// A1.COVERAGE: the static check that every live Pill tool (read from the
// Rust source, ../../coverage.mjs) is in coverage.json, mapped to scenarios
// that say they cover it or exempt with a reason. Runs once, with no world.
// With no Rust source beside the bench (its runner image), the check cannot
// run: an infrastructure error, never a pass.

import { existsSync } from "node:fs";
import { CRATES_DIR, checkCoverage, extractCatalog, loadCoverage } from "../../coverage.mjs";

/** What to do when A1.COVERAGE fails: the map has drifted from the live tool catalog. */
export const COVERAGE_FIX = "Run `node pill/bench/way/coverage.mjs --write`, then map (a scenario's `covers`) or exempt (with a reason) every new tool in pill/bench/way/coverage.json.";

/** A failed check, said in a line: its problems, then the fix. */
export function coverageFailure(r) {
  const parts = Object.entries(r?.problems ?? {}).filter(([, xs]) => xs.length).map(([k, xs]) => `${k}: ${xs.slice(0, 12).join(", ")}${xs.length > 12 ? ` (+${xs.length - 12})` : ""}`);
  return `A1.COVERAGE failed (${parts.join("; ")}). ${COVERAGE_FIX}`;
}

export const SCENARIOS = [
  {
    id: "A1.COVERAGE.static",
    track: "A1",
    title: "Every live Pill tool is covered or exempt (static)",
    criteria: ["A1.COVERAGE"],
    static: true,
    async run(ctx) {
      if (!existsSync(CRATES_DIR)) throw Object.assign(new Error(`no Pill source at ${CRATES_DIR}: A1.COVERAGE reads the live catalog from it`), { infra: true });
      const { loadScenarios } = await import("../../runner.mjs");
      const scenarios = (await loadScenarios()).all();
      const r = checkCoverage({ catalog: extractCatalog(), coverage: loadCoverage(), scenarios });
      if (!r.pass) ctx?.log?.(coverageFailure(r));
      return r;
    },
    grade(obs) {
      return { criteria: { "A1.COVERAGE": obs?.pass === true }, violations: [], tools: [] };
    },
  },
];
