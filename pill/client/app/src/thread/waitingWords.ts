// The words of a message that waits for its thread's handoff to be answered (`handingOff.ts`), kept on the device until it
// goes: its composer is empty by then, and offline the answer may be long in coming, so a page closed meanwhile (a phone's
// app killed) would lose them. Kept as a draft of their own beside the others (`drafts.ts`: journaled, gone as this device
// signs out, never told to the hub nor drawn as a draft), under this page's mark; a page gone without sending them has them
// given back to the thread's own draft, before what it holds. From the moment it is sent, the message is the outbox's.

import { draftKeys, draftOf, draftsPutRight, hasDraft, keepDictated, keepDraft, keepPart, keptDraft, partOf, putDraft, rereadDrafts, wasKept } from "../drafts";
import type { KeptDraft } from "../drafts";

const HEAD = "waiting:";
/** This page's mark, and the lock that says it still runs: held from its first kept message until it goes. */
const page = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const lockOf = (of: string) => `pill-waiting-words:${of}`;
type Locks = Pick<LockManager, "request">;
const locks = (): Locks | null => (globalThis as { navigator?: { locks?: Locks } }).navigator?.locks ?? null;
let marked = false;
function mark(): void {
  if (marked) return;
  marked = true;
  void locks()
    ?.request(lockOf(page), () => new Promise<void>(() => {}))
    .catch(() => {});
}

let made = 0;

/** Where one message to `thread` is kept while it waits: `put` keeps it as it is now, `drop` lets it go. */
export function waitingWords(thread: string): { put: (d: KeptDraft) => void; drop: () => void } {
  const key = `${HEAD}${page}:${String(++made).padStart(6, "0")}:${thread}`;
  return {
    // Its words as they are given back, so they are known again there (`givenBefore`).
    put: (d) => (mark(), putDraft(key, { ...d, words: d.words.trim() })),
    drop: () => putDraft(key, null),
  };
}

const kept = (key: string) => {
  const [, of, n, thread] = key.split(":");
  return { key, of: of ?? "", n: n ?? "", thread: thread ?? "" };
};

/** Gives back what the page `of` left waiting, each message to its thread's draft in the order it was sent. */
function giveBack(of: string): void {
  // What that page sent just before it went is gone from the store already; that it is may not be heard of here yet.
  rereadDrafts();
  const left = draftKeys()
    .filter((key) => key.startsWith(HEAD))
    .map(kept)
    .filter((k) => k.of === of && k.thread)
    .sort((a, b) => (a.n < b.n ? 1 : -1));
  // The last sent first: each goes before what the draft holds by then.
  for (const { key, thread } of left) {
    const d = keptDraft(key);
    const more = d.words.trim() || d.cites.length || d.notes.length || d.refs.length;
    if (more) {
      // The pastes first: the words that name them are read after. As the member's own, so the hub is told of them.
      for (const part of ["pastes", "cites", "notes", "refs"] as const) if (d[part].length) keepPart(part, thread, [...d[part], ...partOf(part, thread)]);
      // Nor that they were spoken: a composer open on it takes the words in as they are written, with what is said of them.
      if (d.dictated && d.words.trim()) keepDictated(thread, true);
      keepDraft(thread, [d.words.trim(), draftOf(thread)].filter((w) => w.trim()).join("\n\n"));
    }
    putDraft(key, null);
  }
}

/** Whether `words` are messages to `thread` that waited, one after another. */
function wereWaiting(thread: string, words: string): boolean {
  const keys = draftKeys().filter((key) => key.startsWith(HEAD) && kept(key).thread === thread);
  let rest = words;
  while (keys.length && rest) {
    // The longest first: a message may hold a blank line of its own.
    let end = rest.length;
    while (end > 0 && !keys.some((key) => wasKept(key, rest.slice(0, end)))) end = rest.lastIndexOf("\n\n", end - 1);
    if (end <= 0) return false;
    if (end === rest.length) return true;
    rest = rest.slice(end + 2);
  }
  return false;
}

/**
 * What was given back to `thread`'s draft (by this tab or another) since it held `was`, now that it holds `now`: the words
 * put before `was`; "" for none, or where the draft was changed in any other way.
 */
export function givenBefore(thread: string, was: string, now: string): string {
  if (now === was) return "";
  if (was.trim()) return now.endsWith(`\n\n${was}`) ? now.slice(0, -was.length - 2) : "";
  // A draft of nothing says nothing of where the words came from: another tab may be writing them.
  return wereWaiting(thread, now) ? now : "";
}

/** Gives back what each page gone left waiting: at once, or as soon as one still running (another tab, which will send
 *  its own) goes. With no locks to ask (a page not served securely), every other page is taken as gone: words shown twice,
 *  never lost. */
export async function giveBackWaiting(): Promise<void> {
  await draftsPutRight();
  // `draftKeys` names those let go too (the journal remembers them a while): nothing is asked of their pages.
  const pages = new Set(draftKeys().filter((key) => key.startsWith(HEAD) && hasDraft(key)).map((key) => kept(key).of));
  pages.delete(page);
  const l = locks();
  await Promise.all([...pages].map((of) => (l ? l.request(lockOf(of), () => giveBack(of)) : giveBack(of))));
}

if (typeof document !== "undefined") void giveBackWaiting().catch((err) => console.error("words left waiting", err));
