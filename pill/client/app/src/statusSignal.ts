// The status of the line as the screens read it. The engine says a whole one each time any part of it moves, and the
// count of commands not answered yet moves several times on every thread opened. What the hub offers, the member and the
// line are read all over the app, in each thread kept mounted too: said again with each count, all of that worked again
// for nothing.

import { createSignal } from "solid-js";
import type { Accessor } from "solid-js";
import type { Status } from "@pill/sync";

/** Whether `now` says what `was` did but for how many commands wait. */
export function onlyWaitingMoved(was: Status, now: Status): boolean {
  if (was.waiting === now.waiting) return false;
  const a = was as unknown as Record<string, unknown>;
  const b = now as unknown as Record<string, unknown>;
  // Each status comes through the worker as a new object, its lists too: compared by what they say.
  const same = (k: string) => k === "waiting" || a[k] === b[k] || (typeof b[k] === "object" && JSON.stringify(a[k]) === JSON.stringify(b[k]));
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length && keys.every((k) => k in a && same(k));
}

/**
 * The status, and what takes each one the engine says. `waiting` is a signal of its own behind the same object: who reads
 * it is told of every count, and who reads anything else of the status only when something else of it moved.
 */
export function createStatus(): [Accessor<Status | null>, (s: Status | null) => void] {
  const [status, setStatus] = createSignal<Status | null>(null, { ownedWrite: true });
  const [waiting, setWaiting] = createSignal(0, { ownedWrite: true });
  let last: Status | null = null;
  const tell = (s: Status | null) => {
    const was = last;
    last = s;
    if (s) setWaiting(s.waiting);
    if (was && s && onlyWaitingMoved(was, s)) return;
    setStatus(() => s && Object.defineProperty({ ...s }, "waiting", { get: waiting, enumerable: true }));
  };
  return [status, tell];
}
