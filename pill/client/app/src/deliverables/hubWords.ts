// A deliverable command's refusal in words a person can act on, where the record's own words are written for agents.
// Everything else is said as the hub said it, less what only an agent reads: a row's id, a command to call.

/**
 * A note on a file with no first version: the hub may still be reading it (a large file on a slow link), or may never
 * (its machine away, the file gone), so the words promise no wait.
 */
export const NOT_READY_FOR_NOTES = "This file can't take notes until it has a first version.";
/** Discarded, or its file's notes cleared, somewhere else since it was read here. */
export const NOTE_GONE = "That note is no longer there.";
export const FILE_GONE = "This file is no longer there.";
export const VERSION_GONE = "That version is no longer there.";
/** A draft sent from another tab or device since: a sent note is resolved, never discarded. */
export const NOTE_SENT = "Already sent. Resolve it instead.";
export const FILE_ARCHIVED = "This file is archived. Restore it first.";
/** A note's file the hub let go of between its upload and the note. */
export const ATTACHED_GONE = "An attached file is no longer kept. Attach it again.";

/** An id as the record makes them: a short kind, then 26 of Crockford's letters. */
const ID = "[a-z]{2,5}_[0-9A-HJKMNP-TV-Z]{26}";
/** What an id's row is called, by the id's kind. */
const CALLED: Record<string, string> = { dnt: "that note", del: "this file", rev: "that version", att: "that file", thr: "that thread", prj: "that project", out: "that outcome", itm: "that task" };
/** What an id's row is, with no "that" before it: what "no such …" says of one the hub says there is none of. */
const NOUN: Record<string, string> = { dnt: "note", del: "file", rev: "version", att: "file", thr: "thread", prj: "project", out: "outcome", itm: "task" };
/** The kinds the record names an id by, before it (`revision rev_…`). */
const KINDS = "deliverable_note|deliverable_revision|deliverable|revision|note|file|attachment|thread|project|outcome|item";
/** A row that is not there, by its kind as the record names it. */
const GONE: Record<string, string> = { deliverable_note: NOTE_GONE, deliverable: FILE_GONE, deliverable_revision: VERSION_GONE, thread: "That thread is no longer there.", project: "That project is no longer there.", outcome: "That outcome is no longer there.", item: "That task is no longer there." };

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
  if (/has no revision yet/i.test(reason)) return NOT_READY_FOR_NOTES;
  const gone = new RegExp(`\\b([a-z_]+) \`?${ID}\`? does not exist`).exec(reason);
  if (gone) return GONE[gone[1]!] ?? "That is no longer there.";
  if (/revision \S+ is not one of/i.test(reason)) return VERSION_GONE;
  if (/no file \S+ is kept on the hub/i.test(reason)) return ATTACHED_GONE;
  if (/only your own drafts are discarded/i.test(reason)) return NOTE_SENT;
  if (/the deliverable is archived/i.test(reason)) return FILE_ARCHIVED;
  const drafts = /at most (\d+) drafts of yours/i.exec(reason);
  if (drafts) return `You have ${drafts[1]} drafts on this file. Send or discard some first.`;
  return withoutIds(reason);
}
