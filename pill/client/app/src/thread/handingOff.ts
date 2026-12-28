// A thread's handoff to another model or harness on its way to the hub (`thread.handoff`): what is sent to the thread
// meanwhile waits for the hub's word on it, so words written for the harness just picked never run in the one the
// thread was on. Kept by thread, not by composer: the member may leave the thread and come back before the answer.

import type { Target } from "./handoffHints";

/** Where a handoff takes its thread, and where the thread ran as it was picked. `same`: whether a thread at the one is at
 *  the other, with nothing more asked of it (another place). */
export interface Move {
  from: Target;
  to: Target;
  same: (a: Target, b: Target) => boolean;
}

interface OnItsWay {
  /** Why it did not happen, or null once it did. Never rejects. */
  answer: Promise<string | null>;
  move: Move | null;
  /** Where the thread runs as far as the hub has answered: shared with those picked before it. */
  stands: { at: Target | null };
}

/** Each thread's latest handoff not answered yet. */
const waiting = new Map<string, OnItsWay>();

/**
 * The thread's handoff is on its way: `sent` says why it did not happen, or null once the thread moved. Answers the same,
 * but for one refused where the thread runs there all the same (picked back to, the pick between them refused too): it
 * asked for nothing, and is no refusal.
 */
export function handOff(thread: string, sent: Promise<string | null>, move: Move | null = null): Promise<string | null> {
  const before = waiting.get(thread);
  const stands = before?.stands.at ? before.stands : { at: move?.from ?? null };
  const settle = async (to: Move): Promise<string | null> => {
    const why = await sent;
    if (why === null) return (stands.at = to.to), null;
    if (!before) return why;
    // Those picked before it say first where it runs.
    await before.answer;
    return stands.at && to.same(stands.at, to.to) ? null : why;
  };
  const on: OnItsWay = { answer: move ? settle(move) : sent, move, stands };
  waiting.set(thread, on);
  void on.answer.then(() => {
    if (waiting.get(thread) === on) waiting.delete(thread);
  });
  return on.answer;
}

/** Where the thread's latest handoff not answered yet takes it: what a pick made meanwhile changes. Null for none on its
 *  way, or one that did not say. */
export const headedTo = (thread: string): Target | null => waiting.get(thread)?.move?.to ?? null;

/** Whether a handoff of the thread is not answered yet. */
export const handingOff = (thread: string): boolean => waiting.has(thread);

/** The thread's handoff answered, the latest one where another was picked meanwhile: null once it moved, else why not. */
export async function handedOff(thread: string): Promise<string | null> {
  let why: string | null = null;
  for (let on = waiting.get(thread); on; on = waiting.get(thread)) {
    why = await on.answer;
    if (waiting.get(thread) === on) break;
  }
  return why;
}

/** The thread's handoff as it is on its way now, for what is sent behind it: taken as Send is pressed, since a refused one
 *  is no longer on its way by the time the message could go. None on its way: null. */
export const onceHandedOff = (thread: string): Promise<string | null> | null => (handingOff(thread) ? handedOff(thread) : null);
