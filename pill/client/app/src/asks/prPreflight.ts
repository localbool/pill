// A pre-flight approval for a pull request (NI-W2): a `preflight_approval` part of `category: "pull_request"` that pins
// the pull request's own deliverable (`application/vnd.pill.pull-request+json`). Such a part is answered by acting on
// the pull request itself (Approve, Request changes, Merge through `integration.pr_action`, which settles the part as
// the member), or declined in place with the ask's own No. Here, the pure reading of it: whether a part is one, the pin
// it acts on (by the pinned deliverable's own row: a forge's card, never a file that only declares the media type), and
// the word its settled chip says. A part with no pull request pinned reads as every other pre-flight approval does. Pure.

import { PR_DONE, isForgePullRequestRow, isPullRequestMediaType, prRef, shortSha, type PrAction, type PrIntent, type PrRowFacts, type PullRequestSnapshotV1 } from "../deliverables/pullRequest/prTypes";
import type { Fact, PinnedDeliverable, Preflight } from "./preflightApproval";
import type { Value } from "./when";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/inbox";
import "../i18n/catalogs/en/asks";

/** What `integration.pr_action` says it settled a part through, by action. */
export const PR_THROUGH = { approve: "pr_approve", merge: "pr_merge", request_changes: "pr_request_changes" } as const;

/** A pinned deliverable's own row facts, by its id: undefined while read, null for none (`prRows.ts`). */
export type PinRowOf = (deliverable: string) => PrRowFacts | null | undefined;

/**
 * The pull request a pull request pre-flight acts on, by what each pinned deliverable's own row says (never what its pin
 * declares): the first pin whose row is a forge's pull request card (`isForgePullRequestRow`), those declared as one
 * asked first, then the rest (a pin that declares no media type included). `"wait"` while a row asked before it is
 * still read; null for any other part, and for one that pins none (a file kept under the pull request's media type, an
 * Artifact, is none): that part reads as every other pre-flight approval does.
 */
export function prPinOf(p: Pick<Preflight, "category" | "deliverables">, rowOf: PinRowOf): PinnedDeliverable | "wait" | null {
  if (p.category !== "pull_request") return null;
  const typed = p.deliverables.filter((d) => isPullRequestMediaType(d.mediaType));
  for (const d of [...typed, ...p.deliverables.filter((d) => !typed.includes(d))]) {
    const row = rowOf(d.deliverable);
    if (row === undefined) return "wait";
    if (isForgePullRequestRow(row)) return d;
  }
  return null;
}

/** The pull request itself, as an ask names it: `pull request`, `the merge request !57`, `acme/atlas #4182`, `#12`. */
const THIS_PR = String.raw`(?:(?:the |this )?(?:pull request|merge request|pr|mr)(?: (?:[\w.-]+(?:/[\w.-]+)+ ?)?[#!]\d+)?|(?:[\w.-]+(?:/[\w.-]+)+ ?)?[#!]\d+)`;
/** Merging it, said whole: `Merge` with the pull request named, or a method's own words, alone or with it named. */
const MERGES_PR = new RegExp(`^(?:merge ${THIS_PR}|(?:squash|rebase) (?:and|&) merge(?: ${THIS_PR})?)$`, "i");

/**
 * What a pull request pre-flight recommends: what its yes records (`outward_kind`), else its action, where that says
 * the whole of it: merging this pull request (`MERGES_PR`), or a review that opens with Approve or Review. A merge ask
 * is merged at one press, so nothing looser is read as one: a branch merged or rebased into another, conflicts merged,
 * a "merge request" (a name, never the verb) or a button that only says Merge. `"unknown"` for all of those: its bar
 * leads with Approve, and its Merge is confirmed first.
 */
export function prIntent(p: Pick<Preflight, "outwardKind" | "action">): PrIntent {
  if (p.outwardKind) return p.outwardKind === PR_THROUGH.merge ? "merge" : p.outwardKind === PR_THROUGH.approve ? "approve" : "unknown";
  const words = p.action.trim().replace(/\s+/g, " ").replace(/ ?[?.!]+$/, "");
  if (MERGES_PR.test(words)) return "merge";
  return /^(?:approve|review)\b/i.test(words) ? "approve" : "unknown";
}

/**
 * What the hub answers the part with once the forge took `action` (`git_forge.rs` `settlement`), for what the ask reads
 * before it is sent (`EnsureActive`): which questions it opens, and whether it closes the ask. A yes only where that is
 * what the part's yes records (`outward_kind`; a merge also where it says none); else words, never a yes. The words of a
 * review or a merge are the hub's own to write (they name the commit merged): here only what was done.
 */
export function prAnswer(action: PrAction, outwardKind: string, comment = ""): Value {
  if (action === "request_changes") return { kind: "text", text: `${PR_DONE.request_changes}: ${comment.trim()}` };
  const yes = outwardKind === PR_THROUGH[action] || (action === "merge" && !outwardKind);
  return yes ? { kind: "yes" } : { kind: "text", text: `${PR_DONE[action]} on the forge` };
}

type Named = Pick<PullRequestSnapshotV1, "forge" | "repo" | "number" | "head_branch" | "head_sha" | "base_branch">;

/** Whether a part's target only names the pull request its card names (`acme/atlas #4182`). */
export function prTargetSaid(s: Named, target: string): boolean {
  const ref = prRef(s);
  return [ref, s.repo, `${s.repo} ${ref}`, `${s.repo}${ref}`].includes(target.trim());
}

/**
 * Whether a fact only says again what the pull request's card shows: its branches, its repository and number, or its
 * head commit, under a label that means it. The asker's own words are left out only where they match the forge's to the
 * letter: one that says anything else (another base, the two branches the wrong way round), or is marked, is always drawn.
 */
export function prFactSaid(s: Named, f: Fact): boolean {
  if (f.tone !== "normal") return false;
  const label = f.label.trim().toLowerCase();
  const value = f.value.trim();
  const { head_branch: head, base_branch: base } = s;
  if (/^(?:into|base|base branch|target|target branch)$/.test(label)) return value === base || value === `${base} from ${head}`;
  if (/^(?:from|head|head branch|source|source branch)$/.test(label)) return value === head || value === `${head} into ${base}`;
  if (/^(?:branch|branches)$/.test(label)) return [head, `${head} into ${base}`, `${head} \u2192 ${base}`, `${head} -> ${base}`].includes(value);
  if (/^(?:repo|repository|project|pull request|merge request|pr|mr)$/.test(label)) return prTargetSaid(s, value);
  if (/^(?:commit|head commit|sha)$/.test(label)) return !!s.head_sha && [s.head_sha, shortSha(s.head_sha)].includes(value.toLowerCase());
  return false;
}

const o = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/**
 * The settled chip of a pull request pre-flight, from its answer: Approved, Merged or Changes requested by what the
 * hub settled it through, Declined for a plain No. Null when the answer says none of these (the part's own words then).
 */
export function prSettled(part: unknown): { word: string; no: boolean } | null {
  const a = o(o(part).answer);
  if (!Object.keys(a).length) return null;
  const through = typeof a.through === "string" ? a.through : "";
  if (through === PR_THROUGH.approve) return { word: t("inbox.approved"), no: false };
  if (through === PR_THROUGH.merge) return { word: t("asks.pr.merged"), no: false };
  if (through === PR_THROUGH.request_changes) return { word: t("asks.pr.changes"), no: true };
  if (o(a.value).kind === "no") return { word: t("asks.declined"), no: true };
  return null;
}
