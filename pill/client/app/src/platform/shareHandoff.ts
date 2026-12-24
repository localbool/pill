// What a share from another app, or a Shortcut (Siri, the Action Button), hands to the screen it opens: the files to
// attach in a new thread's composer (`RichEditor`), words and files for the Assistant's In-app chat (`InAppChat`), and
// a dictation to start in the composer's mic (`VoiceButton`). The runtime queues each (`shell/BridgeRuntime.tsx`) and
// goes to the screen; the screen takes it once, when it is drawn or at once if it already is. Nothing here sends.
//
// A plain store with listeners (no Solid), so it is tested with no page. Each hand-off is kept a short while only: one
// no screen took (the app left at once, the screen never drawn) is dropped rather than turning up later somewhere else.

import type { PendingAppIntent, ShareDestination } from "./types";

/** Where a hand-off goes: the Assistant's In-app chat, or a new thread at Home (`null`) or in a project. */
export type HandoffPlace = { kind: "in-app" } | { kind: "new"; project: string | null };

/**
 * Where a share or Shortcut lands: the Assistant's In-app chat when it named the Assistant and that chat is on, a new
 * thread in the project it named while that project is open (`open` gives its id back, else null), else a new thread
 * at Home.
 */
export function handoffPlaceFor(destination: ShareDestination | undefined, inApp: boolean, open: (id: string) => string | null): HandoffPlace {
  if (destination?.kind === "project") return { kind: "new", project: open(destination.id) };
  if (destination?.kind === "assistant" && inApp) return { kind: "in-app" };
  return { kind: "new", project: null };
}

/** How long a share or Shortcut waits, on a cold start, for its project or the In-app chat to be known (then Home). */
export const DESTINATION_WAIT_MS = 4_000;

/**
 * What the device's copy says of where a share or Shortcut lands, as it comes in. Each read is undefined while the copy
 * cannot say yet (a cold start before the sync worker answers), never a guess: a row the copy does not hold reads as
 * none only once it has caught up.
 */
export interface DestinationReads {
  /** Whether the Assistant's In-app chat is on; undefined while not known. */
  inApp(): boolean | undefined;
  /** The project's id while it is open, null when archived or unknown, undefined while not known. */
  project(id: string): string | null | undefined;
  /** Wakes on each change that may make the destination known; gives back its release. */
  listen(destination: ShareDestination, wake: () => void): () => void;
}

let waiting: (() => void) | null = null;

/**
 * Where a share or Shortcut lands (`handoffPlaceFor`), told to `done` once the copy can say: at once when it already
 * can, else as the project's row or the channels come, else Home after `ms`. A newer share or Shortcut, a sign-out
 * (`clearShareHandoffs`) or the runtime stopping (`cancelPlaceWait`) lets a wait still running go, never told.
 */
export function placeWhenKnown(destination: ShareDestination | undefined, reads: DestinationReads, done: (to: HandoffPlace) => void, ms = DESTINATION_WAIT_MS): void {
  cancelPlaceWait();
  const known = (): HandoffPlace | null => {
    if (destination?.kind === "project") {
      const id = reads.project(destination.id);
      return id === undefined ? null : { kind: "new", project: id };
    }
    if (destination?.kind === "assistant") {
      const on = reads.inApp();
      return on === undefined ? null : handoffPlaceFor(destination, on, () => null);
    }
    return { kind: "new", project: null };
  };
  const now = known();
  if (now || !destination) return done(now ?? { kind: "new", project: null });
  let over = false;
  let release: (() => void) | null = null;
  const stop = () => {
    over = true;
    clearTimeout(timer);
    if (waiting === cancel) waiting = null;
    release?.();
    release = null;
  };
  const cancel = () => {
    if (!over) stop();
  };
  const finish = (to: HandoffPlace) => {
    if (over) return;
    stop();
    done(to);
  };
  const wake = () => {
    if (over) return;
    const to = known();
    if (to) finish(to);
  };
  waiting = cancel;
  const timer = setTimeout(() => finish(handoffPlaceFor(destination, reads.inApp() ?? false, (id) => reads.project(id) ?? null)), ms);
  const off = reads.listen(destination, wake);
  // Told at once as it was watched (a row already come): let go of here, as the wait is over already.
  if (over) off();
  else {
    release = off;
    wake();
  }
}

/** Lets a share's or Shortcut's wait for its destination go (`placeWhenKnown`), never telling it. */
export function cancelPlaceWait(): void {
  waiting?.();
}

/** How long a queued share's files or words wait for their screen. */
export const SHARE_HANDOFF_TTL_MS = 2 * 60_000;
/**
 * How long a queued dictation waits for its mic (the composer not drawn yet). Never behind the App lock: one queued
 * while it is up is never queued, and the lock engaging drops one waiting (`clearDictationStart`).
 */
export const DICTATION_HANDOFF_TTL_MS = 60_000;

interface Held<T> {
  value: T;
  at: number;
}

let now: () => number = () => Date.now();
const listeners = new Set<() => void>();
let files: Held<{ project: string | null; files: File[] }> | null = null;
let inApp: Held<{ text: string; files: File[] }> | null = null;
let dictation: Held<{ place: HandoffPlace }> | null = null;
/** The new-thread fields drawn now, each with where it is (`takeSharedWordsHere`). */
const wordTakers = new Set<{ at: () => HandoffPlace | null; take: (words: string) => void }>();

const fresh = <T>(h: Held<T> | null, ttl: number): h is Held<T> => !!h && now() - h.at >= 0 && now() - h.at <= ttl;
const told = () => {
  for (const fn of [...listeners]) {
    try {
      fn();
    } catch {
      // One screen failing never keeps the hand-off from the others.
    }
  }
};

/** Each time something is queued: a screen already drawn takes what is its own. */
export function onShareHandoff(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** Files for a new thread's composer at Home (`null`) or in a project; any queued before and not taken are let go. */
export function queueSharedFiles(project: string | null, list: readonly File[]): void {
  if (!list.length) return;
  files = { value: { project, files: [...list] }, at: now() };
  told();
}

/** The files queued for a new thread here, taken once; null when none are, or they are another place's. */
export function consumeSharedFiles(project: string | null): File[] | null {
  if (!fresh(files, SHARE_HANDOFF_TTL_MS)) {
    files = null;
    return null;
  }
  if (files.value.project !== project) return null;
  const out = files.value.files;
  files = null;
  return out;
}

/** Words and files for the Assistant's In-app chat; added to its composer, never sent. */
export function queueInAppDraft(text: string, list: readonly File[] = []): void {
  const words = text.trim();
  if (!words && !list.length) return;
  inApp = { value: { text: words, files: [...list] }, at: now() };
  told();
}

/** The In-app chat's queued words and files, taken once. */
export function consumeInAppDraft(): { text: string; files: File[] } | null {
  if (!fresh(inApp, SHARE_HANDOFF_TTL_MS)) {
    inApp = null;
    return null;
  }
  const out = inApp.value;
  inApp = null;
  return out;
}

/** A dictation to start in the mic of the place's composer, once it is drawn and the App lock is open. */
export function queueDictationStart(place: HandoffPlace): void {
  dictation = { value: { place }, at: now() };
  told();
}

/** Whether a dictation waits for this place (read without taking it, so a mic not ready yet leaves it queued). */
export function dictationWaiting(place: HandoffPlace): boolean {
  if (!fresh(dictation, DICTATION_HANDOFF_TTL_MS)) {
    dictation = null;
    return false;
  }
  return samePlace(dictation.value.place, place);
}

/** Takes the queued dictation for this place, once: true when the mic should start now. */
export function consumeDictationStart(place: HandoffPlace): boolean {
  if (!dictationWaiting(place)) return false;
  dictation = null;
  return true;
}

/**
 * A drawn new thread's field (`RichEditor`): a share's words for the place it stands on (`at`, null when on none) are
 * given to it (`take`) rather than written to a draft it would write over at its next change. Gives back its release.
 */
export function takeSharedWordsHere(at: () => HandoffPlace | null, take: (words: string) => void): () => void {
  const taker = { at, take };
  wordTakers.add(taker);
  return () => void wordTakers.delete(taker);
}

/** A share's words given to the new thread's field drawn at this place, the newest first: true when one took them. */
export function giveSharedWords(to: HandoffPlace, words: string): boolean {
  const add = words.trim();
  if (!add || to.kind !== "new") return false;
  for (const t of [...wordTakers].reverse()) {
    const at = t.at();
    if (!at || at.kind !== "new" || at.project !== to.project) continue;
    t.take(add);
    return true;
  }
  return false;
}

/** The words to add at the end of a field holding `existing` (`appendDraft` as an insertion): after a blank line. */
export function appendedWords(existing: string, words: string): string {
  const add = words.trim();
  if (!add) return "";
  if (!existing.trim()) return add;
  return `${/\n\n$/.test(existing) ? "" : /\n$/.test(existing) ? "\n" : "\n\n"}${add}`;
}

/** How many times the App lock has engaged (`clearDictationStart`): a dictation asked for before the last one is stale. */
let lockEpoch = 0;

/**
 * Drops a dictation queued and not started yet, and nothing else (a share's files and words stay): the App lock
 * engaging, so a dictation never waits behind the lock to start the mic once it opens. A dictation still on its way
 * (its place not known yet, `dictationLease`) is let go of too, even when the lock has opened again by the time it is.
 */
export function clearDictationStart(): void {
  dictation = null;
  lockEpoch++;
}

/**
 * A dictation's leave to start the mic, taken as it is asked for: good only while the App lock was not up then, has not
 * engaged since (a lock and unlock while its place was still being found count), and is not up now.
 */
export function dictationLease(isLocked: () => boolean): () => boolean {
  const epoch = lockEpoch;
  const lockedAtArrival = isLocked();
  return () => !lockedAtArrival && epoch === lockEpoch && !isLocked();
}

/**
 * A Shortcut's or widget's Ask or Dictate, put where it asked to go (`placeWhenKnown`) and opened there by `open` with
 * its words (an Ask's prompt, never sent). Only a request the app itself kept (`trusted`) queues the mic, and only with
 * its lease good when its place is known (`dictationLease`): a dictation that came, or found its place, behind the App
 * lock opens the composer alone. A destination left out (a widget's Dictate with no project) is Home's new thread; one
 * naming the Assistant (a Shortcut's) is its In-app chat while that is on.
 */
export function placeIntent(
  intent: PendingAppIntent,
  trusted: boolean,
  isLocked: () => boolean,
  reads: DestinationReads,
  open: (to: HandoffPlace, words: string) => void,
  ms = DESTINATION_WAIT_MS,
): void {
  const mayStart = dictationLease(isLocked);
  placeWhenKnown(
    intent.destination,
    reads,
    (to) => {
      if (intent.action === "dictate" && trusted && mayStart()) queueDictationStart(to);
      open(to, intent.action === "ask" ? (intent.prompt ?? "") : "");
    },
    ms,
  );
}

/** Drops every hand-off not taken yet (signed out, the hub left), and a wait for a destination still running. */
export function clearShareHandoffs(): void {
  files = null;
  inApp = null;
  dictation = null;
  cancelPlaceWait();
}

export function samePlace(a: HandoffPlace, b: HandoffPlace): boolean {
  if (a.kind === "in-app" || b.kind === "in-app") return a.kind === b.kind;
  return a.project === b.project;
}

/** For tests: a clock of their own, and a clean store. */
export function resetShareHandoffForTests(clock?: () => number): void {
  now = clock ?? (() => Date.now());
  clearShareHandoffs();
  listeners.clear();
  wordTakers.clear();
}

/**
 * A draft with a share's words added: the words already there are kept (never overwritten) and the share's follow
 * after a blank line.
 */
export function appendDraft(existing: string, words: string): string {
  const add = words.trim();
  if (!add) return existing;
  const kept = existing.replace(/\s+$/, "");
  return kept.trim() ? `${kept}\n\n${add}` : add;
}
