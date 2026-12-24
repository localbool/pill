// The time a snooze is read against: the app's clock, moved on the moment a snoozed thread is due to wake and
// whenever the app is shown again (a phone stops the app's timers while it is away).

import { createEffect, createSignal } from "solid-js";
import { now } from "../ui";

const [woke, setWoke] = createSignal(0, { ownedWrite: true });

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") setWoke(Date.now());
  });
}

/** The time a snooze has passed or not, at least as late as the clock. */
export const wakeNow = (): number => Math.max(now(), woke());

/** Moves `wakeNow` on when the soonest of `due` comes. */
export function wakeAt(due: () => number | null | undefined): void {
  createEffect(due, (at) => {
    if (!at) return;
    const t = setTimeout(() => setWoke(Date.now()), Math.min(Math.max(0, at - Date.now()) + 50, 2 ** 31 - 1));
    return () => clearTimeout(t);
  });
}
