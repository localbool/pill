// A yes that minted something for the member (a thread asked for a node's
// join token or a pairing link): the value, a Copy button, and Done. The hub
// gives it in that one answer, so it stays here until he puts it away; it is
// never kept anywhere else.

import { For, Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Answer } from "@pill/sync";
import { Cmd } from "../settings/Overlay";
import { Ic } from "../ui";
import { midSentence } from "./saidWith";
import { onceItems, onceRefused, type OnceItem } from "./once";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/inbox";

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
      <section class="once" aria-label={t("inbox.once.shown")}>
        <For each={held()}>
          {(it) => (
            <div class="once-it">
              <div class="once-h">
                <b>{it.label}</b>
                <span class="q">{t("inbox.once.shown")}</span>
                <button type="button" class="ib" data-tip={t("inbox.once.doneTip")} aria-label={t("inbox.once.doneWith", { what: midSentence(it.label) })} onClick={() => setHeld((had) => had.filter((h) => h.key !== it.key))}>
                  <Ic i="i-x" />
                </button>
              </div>
              <Cmd lines={[it.value]} label={t("inbox.once.copyThe", { what: midSentence(it.label) })} />
            </div>
          )}
        </For>
        <Show when={refused().length > 0}>
          <div class="once-it">
            <div class="once-h">
              <b>{t("inbox.once.notDone")}</b>
              <button type="button" class="ib" aria-label={t("inbox.once.doneNot")} onClick={() => setRefused([])}>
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
