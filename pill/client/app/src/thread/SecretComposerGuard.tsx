// The composer's guard while a secret ask is open in its thread (Secret ask, "The thread's composer"): words sent there
// that look like a secret (`looksSecret`) are held, nothing is sent, and the way into the ask card's covered field is
// offered first. "Move it to the secret field" empties the composer and puts all of the words into the card's field
// (covered, counted, focused, said aloud; nothing sent); "Send as words" sends them as they are. Typing hides it. A guess
// by shape: it never blocks.

import { Show, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { looksSecret } from "../asks/secretGuard";
import { GUARD as SAY, LOOKS_IN_THREAD } from "../asks/secretGuardWords";
import { announce } from "../shell/Announcer";
import { onPark, useParked } from "./parked";
import { withoutVaultChips } from "./composerModel";

/** The words held, and in which thread's composer. In memory only: never a draft, never on the device. */
const [held, setHeld] = createSignal<{ thread: string; text: string } | null>(null, { ownedWrite: true });

const focusMove = (thread: string) =>
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`.um-secret-cg[data-thread="${CSS.escape(thread)}"] .u-btn.pri`)?.focus());

/**
 * Whether a send from `thread`'s composer is held for the guard: a secret ask is open there (`open`) and the words look
 * like a secret. Held, the guard shows (again) and takes the focus. A vault chip among them is a name, never a secret.
 */
export function guardSecretWords(thread: string | null, text: string, open: boolean): boolean {
  if (!thread || !open || !looksSecret(withoutVaultChips(text))) return false;
  setHeld({ thread, text });
  // Said at once by the app's announcer, every time a send is held: the guard holds two buttons, and a control in a live
  // region is never made inert behind a modal (nor the composer and pane that hold it).
  announce(LOOKS_IN_THREAD(), { urgent: true });
  focusMove(thread);
  return true;
}

/** Typing in the composer hides the guard. */
export function calmSecretGuard(thread: string | null): void {
  if (thread && held()?.thread === thread) setHeld(null);
}

export function SecretComposerGuard(props: {
  thread: string | null;
  /** All of the words, into the card's covered field; the composer emptied. */
  onMove: (text: string) => void;
  /** The words sent as they are. */
  onSend: () => void;
}): JSX.Element {
  // Left (the thread closed, another opened over it): what was held goes, so no stale guard stands there on return.
  onCleanup(() => calmSecretGuard(props.thread));
  onPark(useParked(), () => calmSecretGuard(props.thread));
  const mine = () => {
    const h = held();
    return h && props.thread && h.thread === props.thread ? h : null;
  };
  return (
    <Show when={mine()}>
      {(h) => (
        <div class="um-secret-cg" data-thread={h().thread}>
          <p>{LOOKS_IN_THREAD()}</p>
          <div class="um-secret-acts">
            <button
              type="button"
              class="u-btn pri"
              onClick={() => {
                const text = h().text;
                setHeld(null);
                props.onMove(text);
              }}
            >
              <span>{SAY.move}</span>
            </button>
            <button
              type="button"
              class="u-btn"
              onClick={() => {
                setHeld(null);
                props.onSend();
              }}
            >
              <span>{SAY.asWords}</span>
            </button>
          </div>
        </div>
      )}
    </Show>
  );
}
