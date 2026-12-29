// Which threads a person talks in, and so which have a composer and which a
// list of threads or discussions shows: never a thread a routine opened (it
// is read from the routine's Latest and History, listed or not; one it keeps
// using, or a project's discussion with Hive, `origin.listed`, still takes
// messages), never a
// helper (it is opened from its parent's Helper block), and in a project
// only its discussions: Hive's (every thread a member starts there is Hive's;
// the hub gives it the project's Hive role), and a member's own thread moved
// in from Home in a workspace role (`thread.move` keeps that role and drops
// its outcomes). A project's task threads, run in its other roles, are read,
// not messaged. The Assistant's threads outside a project (a contact's
// conversation, or one tagged for a contact, the owner among them) take
// messages but are never listed: the Assistant shows them, per contact. A
// check-in the hub opens with Hive (`origin.hidden`) is never listed either.
// A discussion an agent or the hub opened with Hive is listed only while the
// member has it pinned or once a person wrote in it (`membersDiscussion`; a
// reply pins it, `needsPinOnReply`); until then it is read under the
// project's Agent discussions, and still takes messages. Unpinning one nobody
// wrote in takes it out of Discussions again. That a person wrote in a thread
// is the hub's `joined_at` (G15), set once and held in the row cut to what a
// list draws at rest too, as the hub reads it (`Thread::members_discussion`);
// this device's own reply (`noteJoined`) counts at once, before the hub's row
// says so, and the last turn being a member's counts for a row from before
// the hub kept `joined_at`.

import { createSignal } from "solid-js";
import type { Row } from "@pill/sync";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/composer";

const s = (v: unknown): string => (typeof v === "string" ? v : "");

/** A member's own thread brought into a project in a role of the workspace: a discussion, not a task. */
export function movedIn(origin: string, outcomes: unknown, workspaceRole: boolean): boolean {
  return workspaceRole && origin === "member" && !(Array.isArray(outcomes) && outcomes.length > 0);
}

/**
 * Whether a thread takes messages. `role` is the thread's role row: while a
 * project thread's role is still being read, it is not (so no composer
 * flashes on a task thread).
 */
export function canMessageThread(row: Row | null | undefined, role: Row | null | undefined): boolean {
  if (!row) return false;
  const origin = row.origin as Row | null | undefined;
  if (s(origin?.kind) === "routine" && origin?.listed !== true) return false;
  // A hidden worker the hub opened with Hive is read, never talked in: it is
  // one-shot, and a message would hold it open.
  if (hubCheckIn(origin?.hidden)) return false;
  if (s((row.parent as Row | null | undefined)?.as) === "helper") return false;
  if (!s(row.project)) return true;
  // A project thread with no role is a discussion the hub has not named Hive's yet.
  if (!s(row.role)) return true;
  if (!role || s(role.id) !== s(row.role)) return false;
  if (s(role.project_role) === "hive") return true;
  return movedIn(s((row.origin as Row | null | undefined)?.kind), row.outcomes, s((role.scope as Row | null | undefined)?.kind) === "workspace");
}

/** The fields of a thread a list reads to tell whether it is listed (see `listedThread`). */
export const LISTED_BY = ["origin.kind", "origin.listed", "origin.hidden", "origin.scope.kind", "parent.as", "role", "project", "outcomes", "assistant.contact_id", "pinned", "turn_by.kind", "joined_at", "project_setup"];

/** Where this device keeps the threads it sent a message into, until the hub's row says so (`joined_at`). */
export const JOINED_KEY = "pill.joined";
/** How many it keeps: the newest, so the list never grows without end. */
export const JOINED_MAX = 500;

const store = (): Storage | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};
const readJoined = (): string[] => {
  try {
    const raw = JSON.parse(store()?.getItem(JOINED_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};
/**
 * The ids, kept in a plain variable as the truth (a signal's new value is read back only once the update has settled,
 * and two replies can land in one task); the signal says to a list that they changed.
 */
let joinedNow: readonly string[] = readJoined();
const [joinedIds, setJoinedIds] = createSignal<readonly string[]>(joinedNow, { ownedWrite: true });

/** Whether this device sent a message into the thread (read in a list's memo, so the list follows a reply at once). */
export function joinedHere(thread: string): boolean {
  joinedIds();
  return !!thread && joinedNow.includes(thread);
}

/**
 * A message of the member's was taken in `thread`: it is theirs now, listed among Discussions on this device at once,
 * and kept listed when it is unpinned. Called once the reply or steer was taken.
 */
export function noteJoined(thread: string): void {
  if (!thread || joinedNow.includes(thread)) return;
  const next = [thread, ...joinedNow].slice(0, JOINED_MAX);
  joinedNow = next;
  setJoinedIds(next);
  try {
    store()?.setItem(JOINED_KEY, JSON.stringify(next));
  } catch {
    // A full or closed store: kept for this session only.
  }
}

/**
 * Whether a person wrote in a thread, from its picked fields or its whole row: the hub's `joined_at` (G15), this
 * device's own record of a reply, or the last turn being a member's.
 */
export function wroteIn(picked: Row, id: string = s(picked.id)): boolean {
  const joined = picked.joined_at;
  if (typeof joined === "number" ? joined > 0 : !!joined) return true;
  if (joinedHere(id)) return true;
  const by = picked["turn_by.kind"] ?? (picked.turn_by as Row | null | undefined)?.kind;
  return s(by) === "member";
}

/**
 * Whether a project's Hive thread is the member's own, from its picked fields (`LISTED_BY`): any but one an agent
 * opened (`origin.kind` `thread`) or the hub opened (`hub`), so one the member started (a handoff of theirs too), one
 * from before origins were kept, a channel's conversation routed into the project, an import, or an origin yet to come.
 * An agent's or the hub's is the member's once they pinned it (a reply pins it: `needsPinOnReply`), wrote in it
 * (`joined_at`) or the turn it took last was theirs; until then it is read under Agent discussions.
 */
export function membersDiscussion(picked: Row, id?: string): boolean {
  // A project's Project setup discussion is the member's from the start, whoever made the project.
  if (picked.project_setup === true) return true;
  const kind = s(picked["origin.kind"]);
  return (kind !== "thread" && kind !== "hub") || promoted(picked, id);
}

/**
 * Whether the member's reply in this thread should pin it, so it moves into their Discussions and stays there: a
 * project's discussion an agent or the hub opened, not pinned yet. Never a hidden worker (it takes no messages), a
 * helper, or a thread outside a project. Pinned only once the reply or steer was taken.
 */
export function needsPinOnReply(row: Row | null | undefined): boolean {
  if (!row || !s(row.project) || row.pinned === true || row.project_setup === true) return false;
  const origin = row.origin as Row | null | undefined;
  if (hubCheckIn(origin?.hidden)) return false;
  if (s((row.parent as Row | null | undefined)?.as) === "helper") return false;
  const kind = s(origin?.kind);
  return kind === "thread" || kind === "hub";
}

/**
 * Whether the hub keeps a project's thread in its `listed` page bucket, from its picked fields (`LISTED_BY`): the
 * mirror's `listed_discussion` (`crates/sync/src/mirror.rs`). One the member opened, or one the hub opened in the open:
 * never a hidden check-in, a worker the hub dispatched on an item (`origin.scope.kind` "item"), nor a helper. Any other
 * origin (an agent's, an import, a page, a channel's conversation routed in) the hub keeps in `agent`, whatever a list
 * shows. What a project's list held counts against the hub's `listed` total.
 */
export function hubListsDiscussion(picked: Row): boolean {
  if (s(picked["parent.as"]) === "helper") return false;
  if (picked.project_setup === true) return true;
  const kind = s(picked["origin.kind"]);
  if (kind === "member") return true;
  return kind === "hub" && !hubCheckIn(picked["origin.hidden"]) && s(picked["origin.scope.kind"]) !== "item";
}

/** Whether the member took an agent's or the hub's discussion as theirs: it is pinned, or a person wrote in it. */
export function promoted(picked: Row, id?: string): boolean {
  return picked.pinned === true || wroteIn(picked, id);
}

/**
 * What a press of Pin on an agent's or the hub's discussion did, in the words of its toast: one that was not in
 * Discussions is added, one nobody wrote in leaves again when it is unpinned, and one a person wrote in is only pinned
 * or unpinned (it stays listed either way).
 */
export function pinSaid(on: boolean, wrote: boolean, hidden = false): string {
  if (hidden) return t(on ? "composer.box.pinned" : "composer.box.unpinned");
  if (on) return t(wrote ? "composer.box.pinned" : "composer.box.listed");
  return t(wrote ? "composer.box.unpinned" : "composer.box.unlisted");
}

/** The roles a list tells discussions by: Hive's, and those of the whole workspace. */
export interface ListedRoles {
  hive: ReadonlySet<string>;
  workspace: ReadonlySet<string>;
}

/**
 * Whether a thread is listed among Threads (Home) or a project's
 * Discussions, from its picked fields (`LISTED_BY`, keyed by their dotted
 * path). `roles`: the Hive roles and the workspace's, a project thread in any
 * other role being a task, not a discussion; `undefined` while they are still
 * read, when only the member's own project threads are listed.
 */
export function listedThread(picked: Row, roles: ListedRoles | undefined, id?: string): boolean {
  if (s(picked["origin.kind"]) === "routine") return false;
  if (hubCheckIn(picked["origin.hidden"])) return false;
  if (s(picked["parent.as"]) === "helper") return false;
  if (!s(picked.project)) return !assistantsThread(picked);
  // While the roles are still read, only the member's own threads: a task
  // never shows under Discussions first and leaves when its role arrives.
  if (!roles) return s(picked["origin.kind"]) === "member" || picked.project_setup === true;
  const role = s(picked.role);
  // A Hive discussion: the member's own only (an agent's or the hub's is read under Agent discussions).
  if (!role || roles.hive.has(role)) return membersDiscussion(picked, id);
  return movedIn(s(picked["origin.kind"]), picked.outcomes, roles.workspace.has(role));
}

/**
 * Whether a thread is a hidden check-in the hub opened with Hive (`origin.hidden`):
 * one-shot, never listed or picked. A discussion of the same name from before
 * check-ins were hidden is a project's coordinator, listed like any other.
 */
export function hubCheckIn(hidden: unknown): boolean {
  return hidden === true;
}

/**
 * Whether a thread outside a project is one of the Assistant's, from its picked fields (`LISTED_BY`): a contact's
 * conversation on a channel, or a thread tagged for a contact (the owner's own among them, once it has a message).
 * The owner's assistant thread before its first message has neither: the workspace names it (`assistant_thread`).
 */
export function assistantsThread(picked: Row): boolean {
  return s(picked["origin.kind"]) === "channel" || !!s(picked["assistant.contact_id"]);
}
