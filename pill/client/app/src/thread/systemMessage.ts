// A system message's one line: what a thread's list shows of a message the hub or the record wrote while it is
// collapsed. The hub says it itself (`from: { kind: "system", summary }`); a message from before it did, or one whose
// summary is missing or only the generic one, is read here from its words, by the templates the hub and the record
// write them from. The phrases are `pill/crates/proto/src/transcript/summary.rs`'s and the ones backend wave #9238 pins
// there: the same template reads the same, old row or new. A summary is always one of the fixed phrases here, so it
// never carries an id, a title or anything else the words held.

import { RAW_ID } from "../shell/refusals";

/** How the record starts what it tells a thread, each thing on a line of its own starting `- `. */
const WHAT_HAPPENED = "What happened:";

/** What follows a member's or an agent's handle in a board wake. */
const BOARD_WAKE = " asked for you on the board: #";

/** The failed-turn template's start: the causes it was shipped with are told apart by the clause after it. */
const FAILED = "Your last turn failed before it finished:";

/**
 * The summary of what a thread sends itself (`thread_send`, `thread_send_attached`, `thread_steer`, a `continue_with`):
 * the hub's `SELF_SENT` (`runner/steer.rs`). Its own words, drawn as a system row, never as the member's.
 */
export const SELF_SENT = "Sent by this thread";

/** The summary of a message no template here knows: one that is not the hub's own words. */
const UNKNOWN = "System message";
/** The summary of a thing under "What happened:" no template here knows. */
const UNKNOWN_THING = "System update";

/** Messages of the hub's and the record's own, by how they start. The failed-turn template is read on its own. */
const PREFIXES: ReadonlyArray<readonly [string, string]> = [
  // The recovery prompt a thread is picked up with after a crash or a restart; the carry-on before it still reads in old lists.
  ["Continue where you left off.", "Thread was resumed after restart"],
  ["Your last turn was cut short:", "Thread was resumed after restart"],
  ["Your last turn stopped at a usage or rate limit", "Thread was resumed after rate limit"],
  ["Nothing new has been seen from this turn for a while.", "Quiet check-in sent"],
  ["Hourly check-in: your thread registration is over an hour old", "Hourly check-in"],
  ["Reminder: this project thread is not registered yet.", "Thread registration reminder"],
  ["Your board watch ", "Board watch matched"],
  ["Your scheduled follow-up in #", "Scheduled follow-up"],
  ["Your scheduled wake ", "Scheduled follow-up"],
  ["Your wake ", "Scheduled wake fired"],
  ["The hub started you as ", "Task dispatched"],
  // A new project's setup discussion opens on this (`project.create`).
  ["Project setup started for ", "Project setup started"],
  ["Dispatched by ", "Task dispatched"],
  ["Dispatched via ", "Task dispatched"],
  ["Targeted wiki refresh of ", "Wiki review started"],
  ["Hive Review of ", "Wiki review started"],
  ["Your change to the pinned wiki page ", "Wiki change was not applied"],
  ["Your request about the wiki page ", "Wiki change was not applied"],
  ["Your move of the wiki pages ", "Wiki move was not applied"],
  ["Your change to the role ", "Role change was not applied"],
  ["Your change to a role ", "Role change was not applied"],
  ["Your change to the programs of the routine ", "Routine change was not applied"],
  ["Your change to a routine ", "Routine change was not applied"],
];

/**
 * The wakes a deliverable's thread is sent (`hub/deliverables.rs`: `notes_wake_text`, `revision_wake_text`), by their
 * whole first line: the hub sends each as a message of its own, never under "What happened:". A send that carries the
 * person's edits with its notes starts with the edits (`fit_parts`). Each names the deliverable by its name and id; the
 * same wake drawn ahead of the hub (`@pill/sync` predict) names it by its id alone, the copy holding no name for it.
 */
const DELIVERABLE_WAKES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:\d+ notes?|Notes) on deliverable (?:"[^\n]*" )?\(del_[0-9A-HJKMNP-TV-Z]{26}\) (?:came from a person's review|were sent to this thread):/, "Review notes sent"],
  [/^A person edited deliverable (?:"[^\n]*" )?\(del_[0-9A-HJKMNP-TV-Z]{26}\)/, "Deliverable was edited"],
  [/^A person accepted a proposed edit to deliverable (?:"[^\n]*" )?\(del_[0-9A-HJKMNP-TV-Z]{26}\)/, "Deliverable edit was accepted"],
];

/**
 * Why a failed turn was taken up again: by the exact clause each shipped wording says after the template's start,
 * then, for a wording this does not know, only a sign-in said to be refreshed reads as one. Anything else is an error.
 */
function failedTurn(text: string): string {
  const why = text.slice(FAILED.length).trimStart();
  if (why.startsWith("its harness was refused a sign-in")) return "Thread was resumed after sign-in refresh";
  if (why.startsWith("its model's provider hit a passing error")) return "Thread was resumed after provider error";
  if (/\bsign-in (?:was )?refreshed\b|\bsign-in refresh\b/i.test(why)) return "Thread was resumed after sign-in refresh";
  return "Thread was resumed after error";
}

/** How a line told on from a check-in archived before it took it starts, then the check-in's id, then what it said. */
const CARRIED_FROM = "Told to an earlier check-in (";
const CARRIED_SAID = ") that stopped before it took it: ";

/** The things the record tells a thread that are known by how they start. */
const HAPPENED: ReadonlyArray<readonly [string, string]> = [
  ["Check-in:", "Hive check-in"],
  ["Dispatch: ", "Hive dispatch"],
  ["React: ", "Hive check-in"],
  ["Micro check-in: ", "Hive micro check-in"],
  ["Micro check-in digest, ", "Hive micro check-in"],
  ["Work came while a check-in ran", "Pending check-in work"],
  ["The hub could not start ", "Task could not be dispatched"],
  ["Stuck: ", "Task marked stuck"],
  ["Woken: ", "Task was woken"],
  ["A lease lapsed: ", "Task lease lapsed"],
  ["Closed: ", "Task closed"],
  ["Sent back: ", "Task sent back"],
  ["A wait resolved: ", "Wait resolved"],
  ["A report joined: ", "Report joined task"],
  ["Ready, and nobody has it: ", "Task ready to claim"],
  ["More room in `", "Role capacity opened"],
  // Single-quoted: the unit tests' loader (test/ts.mjs) reads a word before a double-quoted string as an import.
  ['A question from ', "Question from thread"],
  ["A message on ", "Message received on channel"],
  ["Nudge: ", "Claim idle nudge"],
  ["A stalled claim was taken back: ", "Stalled claim reclaimed"],
  ["Handed on, for Hive to place: ", "Task handed to Hive"],
  ["An ask is waiting, raised by ", "Ask waiting for review"],
  ["A notice was posted by ", "Notice posted"],
  ["A new sender is waiting", "New sender waiting"],
];

/** One thing the record told a thread, by the first line it said it in. */
function happened(raw: string, depth = 0): string {
  const line = raw.trim();
  if (line.startsWith("Your ask “") && line.includes("” is answered by a rule")) return "Ask was answered by rule";
  if (line.startsWith("Hive answered ")) return "Ask was answered by Hive";
  if (line.startsWith("The member answered ")) return "Ask was answered";
  // A machine that reported computer use ready answered a `computer_use` part by itself (the record's own words).
  if (line.startsWith("The machine answered ")) return "Ask was answered";
  if (line.startsWith("The member took back ")) return "Ask answer was taken back";
  if (line.startsWith("A new answer changed your ask ")) return "Ask answer was updated";
  if (line.startsWith("Your ask “") && line.includes(" was withdrawn:")) return "Ask was withdrawn";
  // A member's dismissal with a note (`reduce/ask.rs::withdraw`), and its line for a check-in archived since it asked.
  if (line.startsWith("The member dismissed your ask “")) return "Ask was dismissed";
  if (line.startsWith("The ask “") && line.includes(" raised to you ")) return "Ask updated";
  if (line.startsWith("Your change (") && line.includes(" was not made:")) return "Approved change failed";
  if (line.startsWith(CARRIED_FROM) && depth < 4) {
    const at = line.indexOf(CARRIED_SAID);
    if (at >= 0) return happened(line.slice(at + CARRIED_SAID.length), depth + 1);
  }
  if (line.startsWith("An answer came for an earlier check-in")) return "Ask was answered";
  if (line.startsWith("An answer was taken back for an earlier check-in")) return "Ask answer was taken back";
  if (line.startsWith("An ask was dismissed for an earlier check-in")) return "Ask was dismissed";
  if (line.startsWith("Your helper ") && line.includes(" ended while you waited")) return "Helper finished";
  if (line.startsWith("The job") && line.includes("did not start")) return "Approved job failed to start";
  if (line.startsWith("The job") && line.includes(" started as `")) return "Approved job started";
  if (line.startsWith('A message in "') && line.includes(" was edited")) return "Thread message was edited";
  const found = HAPPENED.find(([prefix]) => line.startsWith(prefix));
  if (found) return found[1];
  // A routine's failures are named by the routine: last, so a task's title that reads the same is never taken for one.
  if (line.includes(" failed ") && line.endsWith(" runs in a row")) return "Routine failed repeatedly";
  return UNKNOWN_THING;
}

/** The first thing the record told a thread under "What happened:", and how many more there are. */
function whatHappened(rest: string): string {
  const things = rest.split("\n").flatMap((l) => (l.startsWith("- ") ? [l.slice(2)] : []));
  const first = things[0];
  if (first === undefined) return UNKNOWN_THING;
  const said = happened(first);
  return things.length > 1 ? `${said} and ${things.length - 1} more` : said;
}

/**
 * The summary of a message the hub or the record wrote, by its words: `"Ask was answered"`, `"Thread was resumed
 * after restart"`, ... A message with no template this knows is a `"System message"`. Never an id.
 */
export function summarizeSystemMessage(raw: string): string {
  const text = (raw ?? "").trimStart();
  if (text.startsWith(WHAT_HAPPENED)) return whatHappened(text.slice(WHAT_HAPPENED.length));
  if (text.startsWith(FAILED)) return failedTurn(text);
  const found = PREFIXES.find(([prefix]) => text.startsWith(prefix));
  if (found) return found[1];
  const first = text.split("\n")[0] ?? "";
  const wake = DELIVERABLE_WAKES.find(([re]) => re.test(first));
  if (wake) return wake[1];
  if (first.includes(BOARD_WAKE)) return "Board wake received";
  return UNKNOWN;
}

/**
 * The templates whose start a person might write too ("Your wake up call is booked"), each with the whole of its first
 * line as the record or the hub writes it: only words that read so are taken for the hub's, where who sent them is not
 * said (`templateSummary`). The summaries themselves stay `summary.rs`'s, by the start alone.
 */
const STRICT: ReadonlyArray<readonly [string, RegExp]> = [
  ["Your wake ", /^Your wake \S+ fired\b/],
  ["Your scheduled wake ", /^Your scheduled wake \S+ fired\b/],
  ["Your scheduled follow-up in #", /^Your scheduled follow-up in #\S+ fired\b/],
  ["Your board watch ", /^Your board watch \S+ on #/],
  ["The hub started you as ", /^The hub started you as `[^`\n]+` on this task\b/],
  ["Project setup started for ", /^Project setup started for [^\n]+\./],
  ["Dispatched by ", /^Dispatched by (?:Hive \(`[^`\n]+`\)|the member) via `item_batch` as `[^`\n]+` on this task\b/],
  ["Dispatched via ", /^Dispatched via `item_batch` as `[^`\n]+` on this task\b/],
  ["Targeted wiki refresh of ", /^Targeted wiki refresh of the .+ wiki\./],
  ["Hive Review of ", /^Hive Review of the .+ wiki\./],
  ["Your change to the pinned wiki page ", /^Your change to the pinned wiki page "[^\n]*" was not made:/],
  ["Your request about the wiki page ", /^Your request about the wiki page "[^\n]*" was not carried out:/],
  ["Your move of the wiki pages ", /^Your move of the wiki pages at "[^\n]*" to "[^\n]*" was not made:/],
  ["Your change to the role ", /^Your change to the role "[^\n]*" was not made:/],
  ["Your change to a role ", /^Your change to a role was not made:/],
  ["Your change to the programs of the routine ", /^Your change to the programs of the routine "[^\n]*" was not made:/],
  ["Your change to a routine ", /^Your change to a routine was not made:/],
];

/**
 * The summary of words written from one of the hub's or the record's templates, or null for any other words: what
 * lets a message from before the hub said whose it was (one naming its own thread, from no channel) be read as the
 * hub's. A person's words that a channel brought in before it was kept which channel (they name the thread too) are
 * null, and stay the person's: "What happened:" counts only with a thing under it (the record never writes it bare),
 * and a template a person's words could start like only as its whole first line reads (`STRICT`).
 */
export function templateSummary(raw: string): string | null {
  const text = (raw ?? "").trimStart();
  const said = summarizeSystemMessage(text);
  if (said === UNKNOWN) return null;
  if (text.startsWith(WHAT_HAPPENED)) return /\n- /.test(text) ? said : null;
  const strict = STRICT.find(([prefix]) => text.startsWith(prefix));
  if (strict && !strict[1].test(text.split("\n")[0] ?? "")) return null;
  return said;
}

/** Whether these words are written from one of the hub's or the record's templates (`templateSummary`). */
export function isSystemTemplate(text: string): boolean {
  return templateSummary(text) !== null;
}

/** A summary that says only that the hub wrote something: one thing, or a first one and how many more. */
const GENERIC = /^System (?:message|update)(?: and \d+ more)?$/;

/**
 * The line a system row shows: the hub's own summary when it said one that reads as words (trimmed, one line, no id)
 * and is not only the generic one while the words say more; else one read from the message's words.
 */
export function systemSummary(said: unknown, text: string): string {
  const own = typeof said === "string" ? said.replace(/\s+/g, " ").trim() : "";
  if (own && !RAW_ID.test(own)) {
    if (!GENERIC.test(own)) return own;
    const read = summarizeSystemMessage(text);
    return GENERIC.test(read) ? own : read;
  }
  return summarizeSystemMessage(text);
}

/** The heading of the hub's line (T5): the line itself, or only "System message" where the line says no more than that. */
export function sysHeading(summary: string): string {
  const said = summary.trim();
  return !said || /^system (message|update)$/i.test(said) ? "System message" : `System message: ${said}`;
}
