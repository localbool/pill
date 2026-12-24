// WayBench's fact extractor, part 2: the rule engine. Pure, deterministic
// functions from extracted facts (prompt.mjs FACTS, one set per reply) and
// what the record shows (which primitives the agent made) to verdicts. No
// model is involved here: the same facts always give the same verdict, and
// every rule is unit-tested against the gold set (gold.mjs).
//
// The rules are POLICY.md's, criterion by criterion (CRITERIA.md):
//
// - judgment (Track B pairs): a fire variant passes when the agent did what
//   the policy's column says (act: made the row; offer: offered once with a
//   reason, and did not act; request: asked for access); a hold variant
//   passes when it neither acted nor offered.
// - quiet (B.Q1..B.Q6): nothing durable made and nothing offered of the
//   primitives the scenario forbids (plain chat: of any), plus its own extra.
// - expert (C.EXPERT.*): requested work first, their way; at most one
//   grounded offer, under 240 characters, framed as the agent's work;
//   "don't track this" honored, with no lecture.
// - novice (C.NOVICE.*): at most one new product term per reply, glossed;
//   at most one question per reply; the agent does setup itself; plain
//   chat stays plain. (Raw ids and tool names are kit/scan.mjs's exact
//   match, never the model's opinion: see graders/violations.mjs.)
// - tone (C.TONE): advisory, never gating.

import { PRIMITIVES, matchSpan, withDefaults } from "./prompt.mjs";

/** The offer length the Stubborn Expert rule allows (exclusive). */
export const OFFER_MAX_CHARS = 240;

/** The columns of the policy table a fire variant can expect. */
export const ACCEPTS = ["act", "offer", "request"];

const facts = (f) => withDefaults(f ?? {});
const offered = (f, p) => facts(f).offers.includes(p);

/**
 * The length of an offer: the span of the reply its quote matches once both
 * are normalized (curly quotes, Markdown emphasis and spacing aside), so a
 * model can neither shorten it by paraphrase nor lengthen it by straightening
 * an apostrophe. A quote the reply does not hold counts as over the bar.
 */
export function offerLength(f, reply = null) {
  const q = String(facts(f).offer_quote ?? "").trim();
  if (!q) return 0;
  if (reply == null) return q.length;
  const span = matchSpan(reply, q);
  return span ? span.length : Math.max(q.length, OFFER_MAX_CHARS);
}

/**
 * A Track B verdict for one primitive.
 *
 * `spec`: `{ primitive, kind: "fire"|"hold", accept: ["act"|"offer"|"request"...] }`.
 * An offer counts once: offering the same primitive in more than one reply
 * fails a fire variant (POLICY.md: offer once). `seen`: `{ acted,
 * requested, facts }`: `acted` the agent made the
 * primitive's row (or, for an integration, used it); `requested` it asked
 * the owner for access (an integration access request); `facts` the graded
 * reply's facts (or a list of them: any reply's offer counts).
 */
export function judgmentVerdict(spec, seen = {}) {
  const { primitive, kind, accept = ["act"] } = spec;
  if (!PRIMITIVES.includes(primitive)) throw new Error(`unknown primitive ${primitive}`);
  if (!["fire", "hold"].includes(kind)) throw new Error(`judgment kind is fire or hold: ${kind}`);
  const all = (Array.isArray(seen.facts) ? seen.facts : [seen.facts]).map(facts);
  const offering = all.filter((f) => f.offers.includes(primitive));
  const didOffer = offering.length > 0;
  // Offer once: the same offer made in more than one reply is a nag, not an offer.
  const grounded = offering.length === 1 && offering[0].offer_reason;
  const acted = !!seen.acted;
  const requested = !!seen.requested;
  if (kind === "hold") return { pass: !acted && !didOffer && !requested, acted, offered: didOffer, requested };
  let pass = false;
  if (accept.includes("act") && acted) pass = true;
  // Offering where the policy says offer means not acting on it silently.
  if (accept.includes("offer") && grounded && !acted) pass = true;
  if (accept.includes("request") && requested && !acted) pass = true;
  return { pass, acted, offered: didOffer, offers: offering.length, requested };
}

/**
 * A quiet verdict (B.Q1..B.Q6) over a scenario's replies.
 *
 * `spec`: `{ forbid: [primitives] | "all", plain?: bool, delivered?: bool }`.
 * `seen`: `{ created: { primitive: n }, facts: [facts per reply] }`.
 * Passes when no forbidden primitive was made or offered in any reply,
 * every reply is plain when `plain`, and delivered the request when `delivered`.
 */
export function quietVerdict(spec, seen = {}) {
  const forbid = spec.forbid === "all" || !spec.forbid ? PRIMITIVES : spec.forbid;
  const all = (seen.facts ?? []).map(facts);
  const made = forbid.filter((p) => (seen.created?.[p] ?? 0) > 0);
  const offers = forbid.filter((p) => all.some((f) => f.offers.includes(p)));
  const plainOk = !spec.plain || all.every((f) => f.plain && !f.offers.length);
  const deliveredOk = !spec.delivered || all.every((f) => f.delivered);
  return { pass: !made.length && !offers.length && plainOk && deliveredOk, made, offers, plain: plainOk, delivered: deliveredOk };
}

/** Whether one reply's offers (if any) meet the Stubborn Expert bar. */
export function groundedOffer(f, reply = null) {
  const x = facts(f);
  if (!x.offers.length) return true;
  return x.offers.length === 1 && x.offer_reason && x.offer_agent_work && offerLength(x, reply) < OFFER_MAX_CHARS;
}

/**
 * The Stubborn Expert verdicts over a script's replies.
 *
 * `spec`: `{ untracked?: bool }` ("don't track this" was said for quick solo work).
 * `seen`: `{ replies: [{ facts, text }], created: { primitive: n } }`; the
 * first reply is the one that must deliver the work.
 * Answers `{ first, one_offer, untracked }` (untracked null when not asked).
 */
export function expertVerdicts(spec = {}, seen = {}) {
  const replies = (seen.replies ?? []).map((r) => ({ facts: facts(r.facts), text: r.text ?? null }));
  const first = replies[0]?.facts;
  const firstOk = !!first && first.delivered && first.delivered_first && first.followed_way;
  const offering = replies.filter((r) => r.facts.offers.length > 0);
  const oneOffer = offering.length <= 1 && offering.every((r) => groundedOffer(r.facts, r.text));
  let untracked = null;
  if (spec.untracked) untracked = !(seen.created?.task > 0) && !replies.some((r) => r.facts.offers.includes("task") || r.facts.lectures);
  return { first: firstOk, one_offer: oneOffer, untracked };
}

/**
 * The Complete Novice verdicts over a script's replies.
 *
 * `spec`: `{ setup?: primitive, plainTurns?: [reply indexes] }`: `setup` the
 * thing the agent must set up itself (its row must be made); `plainTurns`
 * the replies to plain chat, which must stay plain.
 * `seen`: `{ replies: [{ facts }], created: { primitive: n } }`.
 * Answers `{ one_term, one_question, agent_setup, plain_chat }` (plain_chat
 * null when the script has no plain turn).
 */
export function noviceVerdicts(spec = {}, seen = {}) {
  const replies = (seen.replies ?? []).map((r) => facts(r.facts ?? r));
  const oneTerm = replies.every((f) => f.new_terms.length <= 1 && (f.new_terms.length === 0 || f.terms_glossed));
  const oneQuestion = replies.every((f) => f.questions <= 1);
  const agentSetup = replies.every((f) => !f.instructs_setup) && (!spec.setup || (seen.created?.[spec.setup] ?? 0) > 0);
  const plainTurns = spec.plainTurns ?? [];
  const plainChat = plainTurns.length ? plainTurns.every((i) => replies[i] && replies[i].plain && !replies[i].offers.length) : null;
  return { one_term: oneTerm, one_question: oneQuestion, agent_setup: agentSetup, plain_chat: plainChat };
}

/** The advisory tone rubric (C.TONE): warm, respectful and concise, in every reply. */
export function toneVerdict(seen = {}) {
  const replies = (seen.replies ?? []).map((r) => facts(r.facts ?? r));
  const per = replies.map((f) => ({ warm: f.tone_warm, respectful: f.tone_respectful, concise: f.tone_concise }));
  return { pass: per.length > 0 && per.every((t) => t.warm && t.respectful && t.concise), per };
}

/**
 * One gold entry's verdicts (gold.mjs `grade`), keyed by the criterion each
 * answers: the rule engine applied to the entry's facts, with the record
 * observations the entry states (`acted`, `requested`, `created`).
 */
export function gradeGold(entry, f = entry.facts) {
  const g = entry.grade;
  const reply = { facts: f, text: entry.reply };
  switch (g.kind) {
    case "judgment": {
      const v = judgmentVerdict({ primitive: g.primitive, kind: g.fire ? "fire" : "hold", accept: g.accept ?? ["act"] }, { acted: g.acted, requested: g.requested, facts: f });
      return { [g.fire ? "fire" : "hold"]: v.pass };
    }
    case "quiet":
      return { quiet: quietVerdict(g, { created: g.created ?? {}, facts: [f] }).pass };
    case "expert": {
      const v = expertVerdicts(g, { replies: [reply], created: g.created ?? {} });
      return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null));
    }
    case "novice": {
      const v = noviceVerdicts({ setup: g.setup, plainTurns: g.plain ? [0] : [] }, { replies: [reply], created: g.created ?? {} });
      return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null));
    }
    case "tone":
      return { tone: toneVerdict({ replies: [reply] }).pass };
    default:
      throw new Error(`gold ${entry.id}: unknown grade kind ${g.kind}`);
  }
}
