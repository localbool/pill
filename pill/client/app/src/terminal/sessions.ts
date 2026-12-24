// The terminals the member has open, across every machine and sandbox, as the Terminal's tabs and Search's hits show
// them: listed by the hub (`terminalList`), kept here once listed, changed as they open, close and say how they stand.
// No xterm.js here: Search reads it with the Terminal's screen not yet loaded.

import { createSignal } from "solid-js";
import type { TerminalNodeNote, TerminalSessionInfo } from "@pill/sync";
import { labelOf, wordsOf } from "./labels";
import { SessionList } from "./sessionList";

export { labelOf, placeOf, programOf } from "./labels";

const [sessions, setSessions] = createSignal<TerminalSessionInfo[]>([], { ownedWrite: true });
const [notes, setNotes] = createSignal<TerminalNodeNote[]>([], { ownedWrite: true });
const [names, setNames] = createSignal<Record<string, string>>({}, { ownedWrite: true });
// What the signal holds, at once: under Solid 2 a set is not read back until it settles.
const list = new SessionList(setSessions);

/** The terminals listed, oldest first: the Terminal's tabs, in order. */
export const terminalSessions = sessions;
/** The machines a list could not hear from, and why (offline, too old). */
export const terminalNotes = notes;

/** Said as `terminalList` is asked for: its answer is given back with it (`listed`). */
export const listAsked = (): number => list.asking();

/** What `terminalList` said, `asked` when it was: what was opened or closed here since stays so, as do the terminals of `away` machines. */
export function listed(got: { sessions: TerminalSessionInfo[]; notes: TerminalNodeNote[] }, asked: number, away: readonly string[] = []): void {
  if (list.listed(got.sessions, new Set([...got.notes.map((n) => n.node), ...away]), asked)) setNotes(got.notes);
}

/** One terminal as it stands now (opened, subscribed), whole. */
export const putSession = (t: TerminalSessionInfo): void => list.set(t);

/** A terminal's status event, read into it. */
export const patchSession = (node: string, id: string, patch: Partial<TerminalSessionInfo>): void => list.patch(node, id, patch);

/** A terminal closed: its tab goes. */
export const dropSession = (node: string, id: string): void => list.drop(node, id);

/** The terminals as held now (not waiting for the signal to settle). */
export const sessionsNow = (): readonly TerminalSessionInfo[] => list.now;

/** The machines' and sandboxes' names, by node id, for the tabs' words. */
export function setNodeNames(m: Record<string, string>): void {
  const was = names();
  if (Object.keys(m).length === Object.keys(was).length && Object.entries(m).every(([k, v]) => was[k] === v)) return;
  setNames(m);
}

/** A terminal's tab words, its machine by name. */
export function sessionLabel(t: TerminalSessionInfo): string {
  return labelOf(t, names()[t.node] || "Machine");
}

/** The same as the words drawn, each its own. */
export function sessionWords(t: TerminalSessionInfo): string[] {
  return wordsOf(t, names()[t.node] || "Machine");
}

/** A machine's or sandbox's name, by node id. */
export function nodeName(node: string): string {
  return names()[node] || "Machine";
}
