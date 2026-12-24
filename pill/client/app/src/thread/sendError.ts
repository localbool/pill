// Why a new thread's first message was not sent, kept by the draft it was written in: the composer may be on the new
// thread by the time the hub says no, and goes back to the draft, so the words are said wherever the draft shows
// next, once.

import { createSignal } from "solid-js";

const [errors, setErrors] = createSignal<Readonly<Record<string, string>>>({}, { ownedWrite: true });

/** Keeps why the message written in `draft` was not sent, for its composer to say. */
export function noteSendError(draft: string, why: string): void {
  if (!why) return;
  setErrors({ ...errors(), [draft]: why });
}

/** Why the message written in `draft` was not sent, while its composer has not said it yet. */
export function sendErrorFor(draft: string): string {
  return errors()[draft] ?? "";
}

/** Said: it is not said again. */
export function tookSendError(draft: string): void {
  const now = errors();
  if (!(draft in now)) return;
  const rest = { ...now };
  delete rest[draft];
  setErrors(rest);
}
