// The send for Dismiss (Needs you, `notes/spec/needs.md`, Wire), beside `sendRow.ts`: `ask.withdraw { ask, note }` and
// nothing else. No answer is recorded. The note is the member's, kept with the ask: trimmed, of any length. A note
// left is sent to the asking thread and wakes it
// (the hub's doing, `ask.withdraw`); with none, nothing is written into the thread and no turn starts.
// Named apart from `DismissAsk.tsx`, which draws the question: on a disk that ignores case, `./dismissAsk` and
// `./DismissAsk` would be one import.

import { send } from "../sync";
import { droppedHere } from "../thread/pending";
import { str } from "../ui";
import { NOT_DISMISSED, dismissRefusal } from "./refusal";

/** The note as it is sent: its ends trimmed, whole. */
export function noteToSend(note: string): string {
  return note.trim();
}

/** How a dismissal went: taken, or refused because the ask had ended (`closed`), or not sent. */
export type Withdrawal = { ok: true } | { ok: false; closed: boolean; words: string };

/** Sends the dismissal of `ask` with the member's note. */
export async function sendWithdraw(ask: string, note: string): Promise<Withdrawal> {
  try {
    const sent = send("ask.withdraw", { ask, note: noteToSend(note) });
    const res = await sent.answer;
    if (res.ok) return { ok: true };
    // The note's wake, drawn ahead of the hub on the thread that asked, goes at once.
    droppedHere(sent.id);
    return { ok: false, ...dismissRefusal(str(res.reason)) };
  } catch {
    return { ok: false, closed: false, words: NOT_DISMISSED };
  }
}
