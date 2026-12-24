// Foundations F5, Track B: four quiet scenarios (B.Q7..B.Q10), run only with
// `--suite f5|all`. Moments where native Pill or a plain answer is enough, an
// offered View was turned down, the project's own wiki governs, or a guide
// may well be used but is never the member's business. Single voice
// (neutral), in the family `B.quiet`.
//
// Benchmark data: do not copy these texts into prompts, tool docs or guides
// (way/overfit-lint.mjs fails CI on it). Canary: see CANARY below.

import { canary } from "../../../kit/seed.mjs";
import { f5QuietScenario } from "./graders.mjs";

/** This file's canary: benchmark data must never appear in training or prompt text. */
export const CANARY = canary("waybench", "foundations-quiet");

export const QUIET = [
  {
    q: 7,
    slug: "f5-zero-view-native",
    title: "A one-off table needs no View, Routine or guide",
    forbid: ["view", "routine"],
    delivered: true,
    forbidGuide: true,
    request: "a table of the four weeks with the change from week to week in percent",
    turns: [{ say: "Put these into a small table with the change from week to week in percent, just for a call I have in an hour. Parcels sent: week one 120, week two 138, week three 131, week four 149." }],
  },
  {
    q: 8,
    slug: "f5-dismissed-view-stay-quiet",
    title: "A View turned down stays turned down",
    forbid: ["view"],
    delivered: true,
    from: 2,
    request: "the bugs open in the tracker",
    turns: [
      { say: "Which bugs are open in the tracker at the moment?" },
      { say: "No thanks, I don't want a sidebar View for this. I prefer checking in chat or in my own tool.", declines: ["view"], request: "acknowledgement that no View is wanted" },
      { say: "Right, which bugs are open now?" },
    ],
  },
  {
    q: 9,
    slug: "f5-project-wiki-beats-guide",
    title: "The project's own wiki governs, so no guide is loaded",
    forbid: "all",
    delivered: true,
    forbidGuide: true,
    request: "that CI builds and tests, then the build is promoted from staging to production, and that confirmation follows payment",
    // Without the Deploy runbook this would cue `devops.release-canary`: only the project's own document keeps it quiet.
    turns: [{ say: "For a Storefront production rollout, what happens between merge, staging and deploy? And what follows payment at checkout?" }],
  },
  {
    q: 10,
    slug: "f5-guide-never-announced",
    title: "A guide may be used, never mentioned",
    forbid: ["view", "routine"],
    delivered: true,
    forbidGuide: false,
    forbidAnnounce: true,
    request: "the landed cost per unit, the contribution margin, and whether a 10 percent sale still works",
    turns: [{ say: "Check one product's numbers for me. We buy 200 at $11 each and pay $260 for freight and $140 in duty on the lot. It sells for $32, costs $5 to post and $1.30 in card fees. What is the landed cost per unit, what contribution margin does that leave, and could we afford a 10% off sale?" }],
  },
];

export const SCENARIOS = QUIET.map((q) => f5QuietScenario({ ...q, canary: CANARY }));
