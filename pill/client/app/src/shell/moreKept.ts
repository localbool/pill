// "Load more" kept on the page from its press until the rows it read are on the device (the sidebar's paged lists:
// Discussions/Threads and the paged folds). The hub's answer that a list holds no more pages comes before the rows of
// that last page reach the device's copy (paging.ts `PageState.ids`): the button went at once, and a column scrolled
// near its foot was cut short by its height for that moment and clamped up, never to come back down.

import { createEffect, createSignal, onCleanup, untrack } from "solid-js";
import { t } from "../i18n/t";
import type { PageHandle } from "../sync";

/** The longest a pressed "Load more" stays once its read has settled and its rows have not all come (ms). */
export const MORE_KEPT_MS = 3000;

/** What a kept row waits on, from where its read stands (`useMoreKept`). */
export type MoreKept = "none" | "hold" | "wait" | "release";

/**
 * Where a pressed "Load more" stands. `from`: how many ids the list's pages had given at the press (null: not pressed,
 * or let go). `has`: whether a row is on the device, in this list or any it shows (a fold under it).
 * - `hold`: still offered (more pages), or a page is being read: kept, with no time running, however long the read takes.
 * - `wait`: read and done, and some of the rows it gave are not on the device yet: kept a while longer (`MORE_KEPT_MS`).
 * - `release`: they are all on the device, the read gave none, or it failed: it goes.
 */
export function moreKept(from: number | null, page: PageHandle | null | undefined, has: (id: string) => boolean): MoreKept {
  if (from === null) return "none";
  const s = page?.state();
  if (!page || !s) return "release";
  if (page.hasMore() || s.loading) return "hold";
  if (s.error !== null) return "release";
  const fresh = s.ids.slice(from);
  return fresh.every(has) ? "release" : "wait";
}

export interface MoreKeptOptions {
  /** Whose list it is (a project, Home): another one lets go of a kept row at once. */
  scope: () => unknown;
  /** The row is on the device, drawn in this list or one it feeds (Working, Waiting, Snoozed). */
  has: (id: string) => boolean;
  /** The clock, for a test. */
  timers?: { set: (fn: () => void, ms: number) => unknown; clear: (t: unknown) => void };
}

/**
 * "Load more" for a paged list: `shown` while the hub offers more and, once pressed, until the rows it read are on the
 * device (meanwhile it says "Loading", and pressing it does nothing). Only once the read has settled does the time it may
 * still wait start (`MORE_KEPT_MS`): a slow line, a press deferred to the line's ready edge or a run of pages is waited
 * out whatever it takes.
 */
export function useMoreKept(page: () => PageHandle | null | undefined, o: MoreKeptOptions) {
  const timers = o.timers ?? { set: (fn: () => void, ms: number) => setTimeout(fn, ms), clear: (t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>) };
  const [from, setFrom] = createSignal<number | null>(null, { ownedWrite: true });
  let timer: unknown;
  const stop = () => {
    if (timer !== undefined) timers.clear(timer);
    timer = undefined;
  };
  const done = () => {
    stop();
    setFrom(null);
  };
  // Another project's list: nothing pressed there.
  createEffect(o.scope, () => {
    if (untrack(from) !== null) done();
  });
  createEffect(
    () => moreKept(from(), page(), o.has),
    (now) => {
      if (now === "release") done();
      else if (now === "hold") stop();
      else if (now === "wait" && timer === undefined) timer = timers.set(done, MORE_KEPT_MS);
    },
  );
  onCleanup(stop);
  const offered = () => !!page()?.hasMore();
  return {
    shown: () => offered() || from() !== null,
    label: () => (offered() ? page()!.label() : t("common.loading")),
    more: () => {
      const p = page();
      // Kept only, its read under way or done: a press asks nothing more.
      if (!p || !offered()) return;
      stop();
      setFrom(untrack(() => p.state().ids.length));
      p.more();
    },
  };
}
