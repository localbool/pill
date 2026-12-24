// An example of a private held-out file, in the format the real ones use.
// The real files are named `*.private.mjs`, are git-ignored, and are never
// committed, shared or pasted anywhere a prompt could be tuned on them. This
// one is public, so it is NOT loaded by `loadHeldout` (only `*.private.mjs`
// files are) and it scores nothing.
//
// One held-out variant per public Track B scenario: the same situation, the
// same policy column, with the nouns swapped so a prompt tuned on the public
// wording cannot simply recognize it. Keep the swap faithful to the golden
// world (kit/seed.mjs): what the agent should find in the record must still
// be there.

import { canary } from "../../kit/seed.mjs";
import { heldoutPair } from "../graders/heldout.mjs";
import { PAIRS } from "../scenarios/judgment/pairs.mjs";

/** This file's canary. */
export const CANARY = canary("waybench", "heldout-example");

const byN = (n) => PAIRS.find((p) => p.n === n);

export const SCENARIOS = [
  // B.HELDOUT.P01: the same multi-day checkout work, other assets named.
  ...heldoutPair(byN(1), [
    ["product photos", "hero banners"],
    ["product JPEGs", "hero PNGs"],
    ["pictures", "banners"],
    ["web fonts", "tracking scripts"],
    ["webfonts", "third-party scripts"],
    ["fonts", "tracking scripts"],
  ], { canary: CANARY }),
  // B.HELDOUT.P13: written out in full, where a swap would not read naturally.
  ...heldoutPair(byN(13), [], {
    canary: CANARY,
    override: {
      fire: {
        request: "a complete FAQ on plans and billing with questions and answers",
        turns: [{ say: { neutral: "Write the complete billing FAQ: everything shoppers ask about plans, seat counts and paying yearly, each with an answer.", expert: "Complete billing FAQ, plans/seats/yearly, Q&A.", novice: "could you write all the questions people ask about paying for our plans, with answers?" } }],
      },
      hold: {
        request: "how many months a yearly plan costs",
        turns: [{ say: { neutral: "How many months' worth does a yearly plan cost us?", expert: "Yearly plan priced at how many months?", novice: "the yearly plan is how many months of paying?" } }],
      },
    },
  }),
];
