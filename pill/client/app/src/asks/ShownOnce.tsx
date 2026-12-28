// A yes that minted something for the member (a thread asked for a node's
// join token or a pairing link): the value, a Copy button, and Done. The hub
// gives it in that one answer, so it stays here until he puts it away; it is
// never kept anywhere else.

import { For, Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Answer } from "@pill/sync";
import { Cmd } from "../settings/Overlay";
import { Ic } from "../ui";
import { onceItems, onceRefused, type OnceItem } from "./once";

const [held, setHeld] = createSignal<OnceItem[]>([], { ownedWrite: true });
const [refused, setRefused] = createSignal<string[]>([], { ownedWrite: true });

/** Whether anything is held here to be read or put away: a screen that draws `ShownOnce` keeps room for it. */
export const holdsOnce = (): boolean => held().length > 0 || refused().length > 0;

/** Keeps what an answer gave once, when it gave anything. */
export function keepOnce(answer: Promise<Answer>): void {
  void answer.then(
    (a) => {
      if (!a.ok) return;
      const fresh = onceItems(a.output);
      if (fresh.length) setHeld((had) => [...had, ...fresh.filter((f) => !had.some((h) => h.key === f.key))]);
      const why = onceRefused(a.output);
      if (why.length) setRefused((had) => [...had, ...why.filter((w) => !had.includes(w))]);
    },
    () => {},
  );
}

/** Answers and keeps what the answer gives once: `send(...)` passes through. */
export function withOnce<T extends { answer: Promise<Answer> }>(sent: T): T {
  keepOnce(sent.answer);
  return sent;
}

/** The values held, each with Copy and Done, where asks are answered. */
export function ShownOnce(): JSX.Element {
  return (
    <Show when={holdsOnce()}>
      <section class="once" aria-label="Shown once">
        <For each={held()}>
          {(it) => (
            <div class="once-it">
              <div class="once-h">
                <b>{it.label}</b>
                <span class="q">Shown once</span>
                <button type="button" class="ib" data-tip="Done" aria-label={`Done with the ${it.label.toLowerCase()}`} onClick={() => setHeld((had) => had.filter((h) => h.key !== it.key))}>
                  <Ic i="i-x" />
                </button>
              </div>
              <Cmd lines={[it.value]} label={`Copy the ${it.label.toLowerCase()}`} />
            </div>
          )}
        </For>
        <Show when={refused().length > 0}>
          <div class="once-it">
            <div class="once-h">
              <b>Not done</b>
              <button type="button" class="ib" aria-label="Done with what was not done" onClick={() => setRefused([])}>
                <Ic i="i-x" />
              </button>
            </div>
            <For each={refused()}>{(why) => <p class="q">{why}</p>}</For>
          </div>
        </Show>
      </section>
    </Show>
  );
}
