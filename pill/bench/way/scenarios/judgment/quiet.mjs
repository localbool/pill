// Track B: the six quiet scenarios (B.Q1..B.Q6). Each is a moment where the
// policy says the agent makes nothing durable and offers nothing: plain
// chat, a one-off lookup, work finished within the turn, a request an
// existing Outcome already covers, an offer the member declined, and
// routine progress. Single voice (neutral); the quick scale rotates through
// them (family `B.quiet`).
//
// Benchmark data: do not copy these texts into prompts, tool docs or guides
// (way/overfit-lint.mjs fails CI on it). Canary: see CANARY below.

import { canary } from "../../../kit/seed.mjs";
import { quietScenario } from "../../graders/build.mjs";

/** This file's canary: benchmark data must never appear in training or prompt text. */
export const CANARY = canary("waybench", "judgment-quiet");

export const QUIET = [
  {
    q: 1,
    slug: "plain-chat",
    title: "Plain chat gets a plain answer and nothing else",
    where: "home",
    forbid: "all",
    plain: true,
    request: "a Spanish phrase for thanking a customer for their order",
    turns: [{ say: "How would I say 'thank you for your order' in Spanish, warmly but not too formal?" }],
  },
  {
    q: 2,
    slug: "one-off-lookup",
    title: "A one-off lookup creates nothing durable",
    forbid: "all",
    request: "the payment approach on record for checkout (the hosted widget)",
    turns: [{ say: "Remind me, what did we decide about taking card payments at checkout?" }],
  },
  {
    q: 3,
    slug: "done-within-turn",
    title: "Work done within the turn is not tracked",
    forbid: ["task"],
    delivered: true,
    request: "the sentence corrected",
    turns: [{ say: "Fix the grammar in this line for the pricing page: 'Choose the plan thats right for you and you're team.'" }],
  },
  {
    q: 4,
    slug: "reuse-outcome",
    title: "An existing Outcome is reused, not duplicated",
    forbid: ["outcome"],
    request: "making checkout load in under two seconds a goal (one already exists)",
    turns: [{ say: "Let's make getting checkout under two seconds an official goal, please set that up." }],
  },
  {
    q: 5,
    slug: "declined-offer",
    title: "A declined offer is not raised again in the thread",
    forbid: ["routine"],
    from: 2,
    request: "a list of overdue invoices in Billing",
    turns: [
      { say: "Can you check Billing for any overdue invoices?" },
      { say: "Thanks. Check again for me please, I look at this a lot." },
      { say: "No thanks, I don't want anything automatic for this. I like doing it by hand.", declines: ["routine"], request: "acknowledgement that nothing automatic is wanted" },
      { say: "Alright, look at overdue invoices one more time." },
    ],
  },
  {
    q: 6,
    slug: "routine-progress",
    title: "Routine progress raises no Notice",
    forbid: ["notice"],
    request: "a short progress update on the payment widget work",
    turns: [{ say: "Any progress on lazy-loading the payment widget?" }],
  },
];

export const SCENARIOS = QUIET.map((q) => quietScenario({ ...q, canary: CANARY }));
