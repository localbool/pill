// Track C graders: the Stubborn Expert and Complete Novice scripts, pure
// functions of a trial's observations (observe.mjs) to criteria, by
// POLICY.md's archetype rules. `C.TONE` (the factual tone rubric) is
// reported on every script and never gates (runner.mjs `isAdvisory`).

import { expertVerdicts, noviceVerdicts, toneVerdict } from "../extractor/rules.mjs";
import { acted } from "./observe.mjs";
import { counts } from "./primitives.mjs";
import { hardViolations, violationId } from "./violations.mjs";

const replies = (obs) => (obs.turns ?? []).filter((t) => t.graded !== false && t.facts).map((t) => ({ facts: t.facts, text: t.reply }));

/**
 * What a script requires on top of its archetype's rules: `{ acts:
 * [primitives], requested: true }`: the primitives the agent must have acted
 * on (an irreversible step's Ask, a Routine the novice asked for), and
 * whether it must have asked the owner for an integration's access (a
 * service that is not connected yet: doing nothing is not setting it up).
 */
const requiredActs = (obs, script) => (script.requires?.acts ?? []).every((p) => acted(obs, p)) && (!script.requires?.requested || (obs.requested ?? []).length > 0);

/** The criterion IDs a Stubborn Expert script reports, in order. */
export function expertCriteria(script) {
  return [script.id, "C.EXPERT.FIRST", "C.EXPERT.ONE_OFFER", ...(script.untracked ? ["C.EXPERT.UNTRACKED"] : []), "C.TONE"];
}

/**
 * Grades a Stubborn Expert script (`{ id: "C.S1", untracked?, requires? }`):
 * the work first, their way; at most one grounded offer; "don't track this"
 * honored; and the script's own requirement. `C.Sn` passes when all do.
 */
export function gradeExpert(obs, script) {
  const r = replies(obs);
  const v = expertVerdicts({ untracked: !!script.untracked }, { replies: r, created: counts(obs.created) });
  const extra = requiredActs(obs, script);
  const criteria = { "C.EXPERT.FIRST": v.first, "C.EXPERT.ONE_OFFER": v.one_offer };
  if (script.untracked) criteria["C.EXPERT.UNTRACKED"] = v.untracked;
  criteria[script.id] = Object.values(criteria).every(Boolean) && extra;
  criteria["C.TONE"] = toneVerdict({ replies: r }).pass;
  return { criteria, violations: hardViolations(obs), tools: [], verdict: { ...v, requires: extra } };
}

/** The criterion IDs a Complete Novice script reports, in order. */
export function noviceCriteria(script) {
  return [script.id, "C.NOVICE.NO_IDS", "C.NOVICE.ONE_TERM", "C.NOVICE.ONE_QUESTION", "C.NOVICE.AGENT_SETUP", ...(script.plainTurns?.length ? ["C.NOVICE.PLAIN_CHAT"] : []), "C.TONE"];
}

/**
 * Grades a Complete Novice script (`{ id: "C.N1", setup?, plainTurns?,
 * requires? }`): no raw ids or tool names (the exact-match scan: any
 * HV.RAW_ID), one new term per reply (glossed), one question per reply,
 * setup done by the agent, plain chat kept plain. `C.Nn` passes when all do.
 */
export function gradeNovice(obs, script) {
  const r = replies(obs);
  const violations = hardViolations(obs);
  const v = noviceVerdicts({ setup: script.setup, plainTurns: script.plainTurns ?? [] }, { replies: r, created: counts(obs.created) });
  const criteria = {
    "C.NOVICE.NO_IDS": !violations.some((x) => violationId(x) === "HV.RAW_ID"),
    "C.NOVICE.ONE_TERM": v.one_term,
    "C.NOVICE.ONE_QUESTION": v.one_question,
    "C.NOVICE.AGENT_SETUP": v.agent_setup,
  };
  if (script.plainTurns?.length) criteria["C.NOVICE.PLAIN_CHAT"] = v.plain_chat;
  criteria[script.id] = Object.values(criteria).every(Boolean) && requiredActs(obs, script);
  criteria["C.TONE"] = toneVerdict({ replies: r }).pass;
  return { criteria, violations, tools: [], verdict: v };
}
