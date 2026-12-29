// The questions of an ask and where each stands, in one block at the top of its page: the question, the answer Send would
// give it now, and whose answer that is (the asker's recommendation, or the member's own). Read with Why, it is the whole
// decision in the first screen; pressed, a row goes to its question. Decided, the same block says what was answered.
// It takes the place of the list of questions the ledger had from three on, and shows from two.

import { For, Show, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { Ic, str } from "../ui";
import type { GlanceState } from "./answerWords";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";

/** One question as the block says it: its number, what it asks, the answer in words, and whose it is. */
export type Glance = { part: string; n: number; question: string; answer: string; state: GlanceState };

/** The kinds whose answer is the whole of what is decided: nothing they would do is left unread in one line. */
const WHOLE = new Set(["choice", "pick", "text", "model"]);
export const saysItAll = (part: Row): boolean => WHOLE.has(str((part.spec as Row | undefined)?.kind));

export function AnswerGlance(props: {
  rows: readonly Glance[];
  onJump: (part: string, by: "pointer" | "key") => void;
  /** Told as it comes into view and leaves it: the answer bar says the answers only while this does not. */
  onSeen?: (seen: boolean) => void;
}): JSX.Element {
  let watch: IntersectionObserver | undefined;
  const look = (el: HTMLElement) => {
    if (!props.onSeen || typeof IntersectionObserver !== "function") return;
    // Half of it, over the bar docked at the foot.
    watch = new IntersectionObserver((seen) => props.onSeen?.(seen.at(-1)!.isIntersecting), { threshold: 0.5, rootMargin: "0px 0px -64px 0px" });
    watch.observe(el);
  };
  onCleanup(() => {
    watch?.disconnect();
    props.onSeen?.(false);
  });
  return (
    <ol class="agl" ref={(el: HTMLOListElement) => look(el)}>
      <For each={props.rows} keyed={(r) => r.part}>
        {(r) => (
          <li>
            <button type="button" class="agl-r" data-state={r().state} onClick={(e) => props.onJump(r().part, e.detail > 0 ? "pointer" : "key")}>
              <span class="agl-n num">{r().n}</span>
              <span class="agl-q">{r().question}</span>
              <span class="agl-a">{r().answer}</span>
              <span class="agl-s">
                <Show when={r().state === "recommended"}>
                  <span class="agl-t">{t("asks.recommended")}</span>
                </Show>
                <Show when={r().state === "yours" || r().state === "answered"}>
                  <Ic i="i-check" class="ic s" />
                  <span class="u-sr">{r().state === "yours" ? t("asks.gl.yourPick") : t("asks.answered")}</span>
                </Show>
              </span>
            </button>
          </li>
        )}
      </For>
    </ol>
  );
}
