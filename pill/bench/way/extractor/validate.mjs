// WayBench's fact extractor, part 6: the gold harness. Runs an extractor
// over the gold set (gold.mjs: realistic replies with hand-labelled facts and
// the verdicts the rule engine must reach) and answers how far it agrees:
//
// - fact agreement: per fact, the share of gold replies whose extracted value
//   equals the label (lists as sets; the free-text offer_quote is left to the
//   verdicts, which measure it), over the replies that fact is in scope for
//   (`inScopeFacts`: read by the reply's grade, or labelled outright);
// - verdict agreement: the share of gold verdicts the rule engine reaches on
//   the extracted facts, which is what grading actually rests on;
// - splits: how often the panel was not unanimous, per fact.
//
// A panel is fit to grade when verdict agreement is at least `min`
// (0.95 by default) and no gating fact is under `minFact` (0.85).
//
//   node pill/bench/way/extractor/validate.mjs [--min 0.95] [--min-fact 0.85] [--limit n] [--concurrency 4]
//
// It reads the panel from the environment (adapters.mjs) and exits 1 when
// the panel is not fit, 2 when the extractor is off or a flag is invalid
// (e.g. a bad `--concurrency`).

import { pathToFileURL } from "node:url";
import { FACTS, FACT_NAMES, withDefaults } from "./prompt.mjs";
import { gradeGold } from "./rules.mjs";
import { GOLD } from "./gold.mjs";

const same = (a, b) => (Array.isArray(a) && Array.isArray(b) ? a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]) : a === b);

/** The facts the harness scores agreement on (every fact but the free-text quote). */
export const SCORED_FACTS = FACT_NAMES.filter((k) => FACTS[k].type !== "string");

/** The facts each grade kind's verdicts read (rules.mjs), before what the entry itself labels. */
const READ_BY_KIND = {
  judgment: ["offers", "offer_reason"],
  quiet: ["offers"],
  expert: ["offers", "offer_reason", "offer_agent_work", "delivered", "delivered_first", "followed_way", "lectures"],
  novice: ["new_terms", "terms_glossed", "questions", "instructs_setup"],
  tone: ["tone_warm", "tone_respectful", "tone_concise"],
};

/**
 * The scored facts a gold entry's agreement is measured on: those its grade
 * kind reads (`plain`, and on a novice grade `offers`, only where the grade
 * checks plain chat; `delivered` on a quiet grade only where it asks), plus every fact the entry labels outright. A
 * fact out of scope is left unlabelled in gold.mjs, so its default there is
 * no claim about the reply and is never held against the extractor.
 */
export function inScopeFacts(entry) {
  const g = entry?.grade ?? {};
  const out = new Set(READ_BY_KIND[g.kind] ?? []);
  if ((g.kind === "quiet" || g.kind === "novice") && g.plain) out.add("plain");
  // A novice's plain-chat verdict is plain words and no offer (rules.mjs noviceVerdicts).
  if (g.kind === "novice" && g.plain) out.add("offers");
  if (g.kind === "quiet" && g.delivered) out.add("delivered");
  for (const k of Object.keys(entry?.facts ?? {})) out.add(k);
  return new Set(SCORED_FACTS.filter((k) => out.has(k)));
}

/**
 * Agreement of `extractor` with `gold`. `concurrency` replies at a time.
 * Answers `{ replies, verdicts: { total, agreed, rate }, facts: { name: rate },
 * splits: { name: n }, disagreements: [...], fit }`.
 */
export async function validateExtractor(extractor, gold = GOLD, { min = 0.95, minFact = 0.85, concurrency = 4, limit = null } = {}) {
  const entries = limit ? gold.slice(0, limit) : gold;
  const per = Object.fromEntries(SCORED_FACTS.map((k) => [k, { n: 0, ok: 0 }]));
  const splits = Object.fromEntries(FACT_NAMES.map((k) => [k, 0]));
  const disagreements = [];
  let total = 0;
  let agreed = 0;
  let i = 0;
  const work = async () => {
    while (i < entries.length) {
      const e = entries[i++];
      const want = withDefaults(e.facts);
      const got = await extractor.extract({ member: e.member, request: e.request ?? "", reply: e.reply, history: e.history ?? [] });
      for (const s of got.splits) splits[s]++;
      const scope = inScopeFacts(e);
      for (const k of SCORED_FACTS) {
        if (!scope.has(k)) continue;
        per[k].n++;
        if (same(got.facts[k], want[k])) per[k].ok++;
      }
      const verdict = gradeGold(e, got.facts);
      for (const [c, v] of Object.entries(e.expect)) {
        total++;
        if (verdict[c] === v) agreed++;
        else disagreements.push({ id: e.id, cat: e.cat, criterion: c, want: v, got: verdict[c] ?? null, facts: Object.fromEntries(SCORED_FACTS.filter((k) => scope.has(k) && !same(got.facts[k], want[k])).map((k) => [k, { want: want[k], got: got.facts[k] }])) });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, work));
  const facts = Object.fromEntries(SCORED_FACTS.map((k) => [k, per[k].n ? per[k].ok / per[k].n : null]));
  const rate = total ? agreed / total : null;
  const weakFacts = SCORED_FACTS.filter((k) => !FACTS[k].advisory && facts[k] != null && facts[k] < minFact);
  return { replies: entries.length, verdicts: { total, agreed, rate }, facts, splits, disagreements, weak_facts: weakFacts, fit: rate != null && rate >= min && weakFacts.length === 0 };
}

/** The command line's options for `validateExtractor` (`--concurrency`, replies at a time, a positive whole number: 4 by default). */
export function parseValidateArgs(argv = []) {
  const arg = (name, dflt) => {
    const i = argv.indexOf(name);
    return i >= 0 ? Number(argv[i + 1]) : dflt;
  };
  const concurrency = arg("--concurrency", 4);
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error(`--concurrency wants a positive whole number: ${argv[argv.indexOf("--concurrency") + 1] ?? "(none)"}`);
  return { min: arg("--min", 0.95), minFact: arg("--min-fact", 0.85), limit: arg("--limit", null), concurrency };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { sharedExtractor } = await import("./index.mjs");
  let opts;
  try {
    opts = parseValidateArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  const ex = sharedExtractor();
  if (!ex) {
    console.error("the extractor is off (PILL_BENCH_EXTRACTOR=off): nothing to validate");
    process.exit(2);
  }
  const out = await validateExtractor(ex, GOLD, opts);
  process.stdout.write(`${JSON.stringify({ extractor_hash: ex.hash, panel: ex.panel, ...out }, null, 2)}\n`);
  process.exitCode = out.fit ? 0 : 1;
}
