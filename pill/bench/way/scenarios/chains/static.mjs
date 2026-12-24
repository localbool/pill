// A2.FAMILY_TWICE: the static check that every family with a mapped tool in
// coverage.json appears in at least two distinct chains (two variants of
// one chain count once). Runs once, with no world.

import { familyTwice } from "../../graders/track-a.mjs";
import { loadCoverage } from "../../coverage.mjs";

export const SCENARIOS = [
  {
    id: "A2.FAMILY_TWICE.static",
    track: "A2",
    title: "Every tool family appears in at least two chains (static)",
    criteria: ["A2.FAMILY_TWICE"],
    static: true,
    async run() {
      const { loadScenarios } = await import("../../runner.mjs");
      const chains = (await loadScenarios()).byTrack("A2").filter((s) => !s.static);
      return familyTwice(chains, loadCoverage());
    },
    grade(obs) {
      return { criteria: { "A2.FAMILY_TWICE": obs?.pass === true }, violations: [], tools: [] };
    },
  },
];
