// Why the hub would not take an answer or an Undo, in plain words, and what can be done: what a row's tick and its toast
// say on every screen. Never the record's own words, which name commands, fields and ids. What a dismissal and a secret
// say, and what Always covers, come with an ask's own card (`refusal.ts`, which says these too).

import type { Row } from "@pill/sync";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/inbox";

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

// What the record says when a change itself cannot be made, whoever says yes and however often.
const PERMANENT = ["not allowed:", "name the thread", "name the paths", "a task's path", "a task names", "a task never"];
// A cap on how many paths a task or a thread is let read: "at most 32 paths", "at most 128 paths node by node".
const PATHS_CAP = /\bat most \d+ paths\b/;

/** Said when the hub refused an answer because its part was rewritten since it was read (`expect_rev`). */
export const REWRITTEN = (): string => t("inbox.no.rewritten");

/**
 * Said when the hub made none of an ask's changes because one of them could not be made: of the ask, where which one is
 * not said here, and on the very change that stopped it (`stoppedPart`).
 */
export const ONE_STOPPED = (): string => t("inbox.no.oneStopped");
export const THIS_STOPPED = (): string => t("inbox.no.thisStopped");

/** The change that stopped its ask's others, by its part's id, as the hub types it (`Rejected::AskPart`); else null. */
export function stoppedPart(rejected: { why?: unknown; part?: unknown } | null | undefined): string | null {
  return rejected?.why === "ask_part" && typeof rejected.part === "string" ? rejected.part || null : null;
}

/** Whether the hub refused an answer because its part was rewritten since it was read: the refusal is the look. */
export function isRewrittenRefusal(reason: string): boolean {
  const r = reason.toLowerCase();
  return r.includes("updated while you were answering") || r.includes("changed while it was being answered");
}

/**
 * Said when the hub refused a yes to a script approval because its programs are no longer what was shown (gap G14): the
 * card draws the proposal as it is now (nothing has to be read before answering again). Classified from the hub's own
 * reason, before it is mapped to the general words below. The words are kept as tests and the hub's reasons pin them.
 */
export const ROUTINE_CHANGED = (): string => t("inbox.no.routine");

/** Whether the hub refused an answer because the routine's programs changed since they were shown (G14). */
export function isRoutineChangedRefusal(reason: string): boolean {
  const r = reason.toLowerCase();
  // Only a refusal about a routine or its programs: "read it again" or a hash on any other ask is not G14.
  if (!/\b(?:routine|programs?)\b/.test(r)) return false;
  return /\bsha-?256\b/.test(r) || r.includes("changed since it was asked") || r.includes("read it again") || /\bprograms? (?:have |has )?changed\b/.test(r) || /\bprograms? (?:are|is) no longer\b/.test(r);
}

/** Said when a part was answered before the one it follows (its `when`): the hub does not ask it yet. */
export const ANSWER_EARLIER = (): string => t("inbox.no.earlier");

/** Whether the hub refused an answer or an edit because the part is not asked under the answers it has. */
export function isInactiveRefusal(reason: string): boolean {
  return reason.toLowerCase().includes("not active under the current answers");
}

/** Said when an answer or a dismissal came after someone else had answered the ask. */
export const ALREADY_ANSWERED = (): string => t("inbox.no.answered");
/** Said when a dismissal came after the ask was withdrawn or dismissed by someone else. */
export const ALREADY_WITHDRAWN = (): string => t("inbox.no.withdrawn");

/** Why an answer was not taken, said to the person who gave it. */
export function refusalWords(reason: string): string {
  // First of all: the hub's words name the role and the project that stopped it, and a project may be called anything
  // ("Networking" is no connection lost). An older hub says it in words alone.
  if (reason.toLowerCase().includes("nothing in this ask was changed")) return ONE_STOPPED();
  if (isRewrittenRefusal(reason)) return REWRITTEN();
  if (isRoutineChangedRefusal(reason)) return ROUTINE_CHANGED();
  if (isInactiveRefusal(reason)) return ANSWER_EARLIER();
  const r = reason.toLowerCase();
  // The hub says it both ways: "already answered", and a part's "that part is answered already" (take it back first).
  if (r.includes("already answered") || r.includes("answered already") || r.includes("answered or withdrawn")) return ALREADY_ANSWERED();
  if (r.includes("withdrawn")) return t("inbox.no.withdrawnSent");
  if (r.includes("another member")) return t("inbox.no.someoneElse");
  if (r.includes("for hive")) return t("inbox.no.hive");
  if (r.includes("names none") || r.includes("`always`")) return t("inbox.no.always");
  if (r.includes("member's to answer")) return t("inbox.no.onlyYou");
  // Only the refusal of blank words: every other refusal of a part's answer also names `text` "with words in it".
  if (r.includes("needs words in it")) return t("inbox.no.writeFirst");
  // A `file` part's answer (the record's `takes`, the hub's `fill_answer_files`).
  if (r.includes("keeps no files")) return t("inbox.no.noFiles");
  if (r.includes("upload at least one file")) return t("inbox.no.upload");
  if (r.includes("this upload takes one file")) return t("inbox.no.oneFile");
  const files = /(?:upload|uploads) at most (\d+)(?: different)? files/.exec(r);
  if (files) return t("inbox.no.tooMany", { n: files[1]! });
  if (r.includes("duplicate file")) return t("inbox.no.twice");
  if (r.includes("no file") && (r.includes("is kept") || r.includes("attachment.upload"))) return t("inbox.no.fileGone");
  if (r.includes("a `file` part takes")) return t("inbox.no.fileOrWords");
  const most = /pick at most (\d+)/.exec(r);
  if (most) return t("inbox.no.pickMost", { n: most[1]! });
  if (r.includes("takes one answer")) return t("inbox.no.pickOne");
  // A yes the record cannot apply as asked: the same yes again is refused the same way, so never "Try again". Before
  // the connection words: a missing connection row is named "connection … does not exist".
  if (r.includes("does not exist")) return t("inbox.no.gone");
  if (PERMANENT.some((words) => r.includes(words)) || PATHS_CAP.test(r)) return t("inbox.no.cant");
  if (r.includes("connection") || r.includes("offline") || r.includes("timed out") || r.includes("network")) return NO_CONNECTION();
  return ANSWER_NOT_SENT();
}

/** Said when an answer did not reach the hub: no connection, or it timed out. */
export const NO_CONNECTION = (): string => t("inbox.noConnection");
/** Said when an answer was not taken for a reason the hub did not name. */
export const ANSWER_NOT_SENT = (): string => t("inbox.no.notSent");

/**
 * What kind of failure a toast says (#19748, item 13), from the words it says: the ask closed elsewhere (`conflict`:
 * View and Open thread), the ask or its routine rewritten since it was read (`rewritten`: Review changes), the hub not
 * reached (`offline`: Retry, with Details), or a refusal that the same press would meet again (`refused`).
 */
export type FaultKind = "conflict" | "rewritten" | "offline" | "refused";
export function faultKindOf(words: string): FaultKind {
  if (words === REWRITTEN() || words === ROUTINE_CHANGED()) return "rewritten";
  if (words === ALREADY_ANSWERED() || words === ALREADY_WITHDRAWN() || words === t("inbox.no.withdrawnSent")) return "conflict";
  // Offline only when the hub was not reached: a refusal it gave (however it reads) is never Retry's to try again.
  if (words === NO_CONNECTION()) return "offline";
  return "refused";
}

/** Said when Undo came after the answer was already acted on (the hub: "the answer has been used"). */
export const ALREADY_USED = (): string => t("inbox.no.used");
/** Said when Undo found nothing to take back (the part has no answer any more). */
export const NOTHING_TO_TAKE_BACK = (): string => t("inbox.no.takenBack");
/** Said when Undo's ask lost the thread that asked it. */
export const ASKER_GONE = (): string => t("inbox.no.askerGone");

/** Said when Undo was refused for a reason the hub did not name: never an answer's "not sent". */
export const UNDO_FAILED = (): string => t("inbox.no.undo");

/** Why an Undo (`ask.take_back`) was not taken, in plain words: the record's own refusals first, then an answer's. */
export function takeBackWords(reason: string): string {
  const r = reason.toLowerCase();
  if (r.includes("answer has been used")) return ALREADY_USED();
  if (r.includes("has no answer")) return NOTHING_TO_TAKE_BACK();
  if (r.includes("thread that asked was removed")) return ASKER_GONE();
  const words = refusalWords(reason);
  return words === ANSWER_NOT_SENT() ? UNDO_FAILED() : words;
}

/** Whether a part is a command to run that the member is asked to start (`change` of the setting `job.start`). */
export function isRemoteJobChange(part: Row): boolean {
  const spec = (part.spec ?? {}) as Row;
  if (str(spec.kind) !== "change") return false;
  const of = (spec.of ?? {}) as Row;
  return str(of.kind) === "setting" && str(((of.command ?? {}) as Row).name) === "job.start";
}
