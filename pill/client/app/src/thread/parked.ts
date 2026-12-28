// A thread pane kept alive out of sight (shell/keptPanes.ts): still mounted, so coming back to it draws at once, but
// never on screen. While it is parked nothing of it may act on the page: no key or paste heard, no timer or poll run, no
// sheet hosted, nothing read out or recorded, no focus held. Read from a context, so a part deep in the pane that takes
// hold of something of the whole page (the sign-in sheet's host, a mic, a clock) lets go of it without being handed a
// prop all the way down. A part drawn anywhere else is never parked.
//
// Where the browser can (thread-lineage.css), its box is there all the while, as big as the thread on screen, with what is
// in it skipped: a size read there is no sign that it is seen, and reading one lays out what no one sees. So a part asks
// `parked`, never its own size, and what looks through the page for the thread on screen leaves out `[data-parked]`.

import { createContext, createEffect, useContext } from "solid-js";
import type { Accessor } from "solid-js";

const never: Accessor<boolean> = () => false;

export const ParkedContext = createContext<Accessor<boolean>>(never);

/** Whether the thread pane this is drawn in is kept out of sight. */
export const useParked = (): Accessor<boolean> => useContext(ParkedContext);

/**
 * Runs `start` once the pane is on screen, and again each time it comes back to it; what `start` returns runs as it
 * goes out of sight, and with the part itself. `parked` is a memo (the pane's own), so a move that leaves the pane where
 * it is starts nothing again.
 */
export function whileShown(parked: Accessor<boolean>, start: () => (() => void) | void): void {
  createEffect(parked, (away) => (away ? undefined : start() || undefined));
}

/** Told as the pane goes out of sight, never as it is made. */
export function onPark(parked: Accessor<boolean>, fn: () => void): void {
  createEffect(parked, (away, was) => void (away && was === false && fn()));
}

/** Told as the pane comes back on screen, never as it is made. */
export function onUnpark(parked: Accessor<boolean>, fn: () => (() => void) | void): void {
  createEffect(parked, (away, was) => (!away && was === true ? fn() || undefined : undefined));
}

/** What has the page's focus, or null where only a pane out of sight still holds it: it lets go in a moment (Thread.tsx). */
export function pageFocus(): Element | null {
  const at = document.activeElement;
  return at?.closest("[data-parked]") ? null : at;
}
