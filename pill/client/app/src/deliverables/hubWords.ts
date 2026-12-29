// A deliverable command's refusal in words a person can act on, where the record's own words are written for agents.
// Everything else is said as the hub said it, less what only an agent reads: a row's id, a command to call.

import "../i18n/catalogs/en/deliverables";
import { t } from "../i18n/t";

/** An id as the record makes them: a short kind, then 26 of Crockford's letters. */
const ID = "[a-z]{2,5}_[0-9A-HJKMNP-TV-Z]{26}";
/** What an id's row is called, by the id's kind. */
const CALLED: Record<string, string> = { dnt: "that note", del: "this file", rev: "that version", att: "that file", thr: "that thread", prj: "that project", out: "that outcome", itm: "that task" };
/** What an id's row is, with no "that" before it: what "no such …" says of one the hub says there is none of. */
const NOUN: Record<string, string> = { dnt: "note", del: "file", rev: "version", att: "file", thr: "thread", prj: "project", out: "outcome", itm: "task" };
/** The kinds the record names an id by, before it (`revision rev_…`). */
const KINDS = "deliverable_note|deliverable_revision|deliverable|revision|note|file|attachment|thread|project|outcome|item";
/** A row that is not there, by its kind as the record names it. */
const GONE = {
  // Discarded, or its file's notes cleared, somewhere else since it was read here.
  deliverable_note: "deliverables.refused.noteGone",
  deliverable: "deliverables.refused.fileGone",
  deliverable_revision: "deliverables.refused.versionGone",
  thread: "deliverables.refused.threadGone",
  project: "deliverables.refused.projectGone",
  outcome: "deliverables.refused.outcomeGone",
  item: "deliverables.refused.taskGone",
} as const;

/** The kind of the id in `m`: `thr` of `thr_…`. */
const kindOf = (m: string): string => /([a-z]{2,5})_[0-9A-HJKMNP-TV-Z]{26}/.exec(m)?.[1] ?? "";

/** A refusal with no id and no command in it: each id by what it is, a bracket that names one dropped. */
function withoutIds(reason: string): string {
  // What a compat fallback reads (`holdCompat.ts`: "unknown field `voice`, expected …") stays as the hub wrote it.
  if (/unknown field/i.test(reason)) return reason;
  const said = reason
    .replace(new RegExp(`\\s*\\([^()]*(?:\`[a-z_]+\\.[a-z_]+\`|${ID})[^()]*\\)`, "g"), "")
    // "no thread thr_…", "has no revision rev_…": the negation kept, "no such thread", never "that thread".
    .replace(new RegExp(`\\bno (?:\\b(?:${KINDS}) )?\`?\\b${ID}\\b\`?`, "g"), (m) => `no such ${NOUN[kindOf(m)] ?? "one"}`)
    .replace(new RegExp(`(?:\\b(?:the|a) )?(?:\\b(?:${KINDS}) )?\`?\\b${ID}\\b\`?`, "g"), (m) => CALLED[kindOf(m)] ?? "that");
  return said === reason ? reason : said.charAt(0).toUpperCase() + said.slice(1);
}

export function deliverableRefusalWords(reason: string): string {
  // The hub may still be reading it (a large file on a slow link), or may never (its machine away, the file gone), so the
  // words promise no wait.
  if (/has no revision yet/i.test(reason)) return t("deliverables.refused.noVersion");
  const gone = new RegExp(`\\b([a-z_]+) \`?${ID}\`? does not exist`).exec(reason);
  if (gone) return t(GONE[gone[1] as keyof typeof GONE] ?? "deliverables.refused.gone");
  if (/revision \S+ is not one of/i.test(reason)) return t("deliverables.refused.versionGone");
  // A note's file the hub let go of between its upload and the note.
  if (/no file \S+ is kept on the hub/i.test(reason)) return t("deliverables.refused.attachedGone");
  // A draft sent from another tab or device since: a sent note is resolved, never discarded.
  if (/only your own drafts are discarded/i.test(reason)) return t("deliverables.refused.sent");
  if (/the deliverable is archived/i.test(reason)) return t("deliverables.refused.archived");
  const drafts = /at most (\d+) drafts of yours/i.exec(reason);
  if (drafts) return t("deliverables.refused.drafts", { n: drafts[1]! });
  return withoutIds(reason);
}
