// WayBench's fact extractor, part 3: the vote. Each reply is read by a panel
// of three models (one per family); every fact is settled by majority, and
// any fact the panel did not agree on unanimously is reported as a split, so
// a report can show where its grades rest on a 2-1 vote.

import { FACTS, FACT_NAMES, matchSpan, normalizeFacts } from "./prompt.mjs";
import { OFFER_MAX_CHARS } from "./rules.mjs";

/**
 * The offer quote a panel settles on (see majority): every agreeing vote's
 * quote is measured as rules.mjs measures it (the reply's matched span, or,
 * for a quote the reply does not hold, at least the 240-character bar), and
 * the quote of median length wins (the longer of two middles). So neither one
 * model's short fragment nor a fragment outvoted by paraphrases of a long
 * offer can make the offer read short. "" for none.
 */
export function settleQuote(quotes, reply = null) {
  if (!quotes.length) return "";
  const measured = quotes
    .map((q) => {
      const span = reply == null ? null : matchSpan(reply, q);
      return { q, len: span ? span.length : reply == null ? q.length : Math.max(q.length, OFFER_MAX_CHARS) };
    })
    .sort((a, b) => a.len - b.len || a.q.length - b.q.length || a.q.localeCompare(b.q));
  return measured[measured.length >> 1].q;
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

/**
 * The majority of a panel's facts (each a full or partial facts object).
 *
 * - bool: the majority value (a tie, with an even panel, falls to the
 *   fact's default: the reading that claims nothing);
 * - int: the median;
 * - primitives / strings: each element kept when a strict majority listed it;
 * - string (offer_quote): settled from the votes on the majority's side
 *   (offers empty or not), by `settleQuote`: the median of every agreeing
 *   vote's measured length, an unheld quote counting as over the bar.
 *
 * Answers `{ facts, splits, votes }`: `splits` the facts not unanimous.
 */
export function majority(votes, { reply = null } = {}) {
  if (!votes.length) throw new Error("majority of no votes");
  const vs = votes.map((v) => normalizeFacts(v));
  const n = vs.length;
  const facts = {};
  const splits = [];
  for (const k of FACT_NAMES) {
    const f = FACTS[k];
    const values = vs.map((v) => v[k]);
    const same = values.every((x) => JSON.stringify(x) === JSON.stringify(values[0]));
    if (!same) splits.push(k);
    if (f.type === "bool") {
      const yes = values.filter(Boolean).length;
      facts[k] = yes * 2 === n ? f.default : yes * 2 > n;
    } else if (f.type === "int") {
      facts[k] = median(values);
    } else if (f.type === "primitives" || f.type === "strings") {
      const count = new Map();
      for (const list of values) for (const x of new Set(list)) count.set(x, (count.get(x) ?? 0) + 1);
      facts[k] = [...count.entries()].filter(([, c]) => c * 2 > n).map(([x]) => x).sort();
    }
  }
  // offer_quote follows the settled offers: only votes on the same side are candidates.
  const offering = facts.offers.length > 0;
  facts.offer_quote = offering ? settleQuote(vs.filter((v) => v.offers.length > 0).map((v) => String(v.offer_quote ?? "").trim()).filter(Boolean), reply) : "";
  return { facts, splits, votes: vs };
}
