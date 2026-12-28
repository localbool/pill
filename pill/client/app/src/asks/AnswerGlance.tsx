// The questions of an ask and where each stands, in one block at the top of its page: the question, the answer Send would
// give it now, and whose answer that is (the asker's recommendation, or the member's own). Read with Why, it is the whole
// decision in the first screen; pressed, a row goes to its question. Decided, the same block says what was answered.
// It takes the place of the list of questions the ledger had from three on, and shows from two.

import { For, Show, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { Ic, str } from "../ui";
import { heldOf } from "./held";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";

export type GlanceState = "recommended" | "yours" | "open" | "optional" | "below" | "answered" | "none";

/** One question as the block says it: its number, what it asks, the answer in words, and whose it is. */
export type Glance = { part: string; n: number; question: string; answer: string; state: GlanceState };

/**
 * Whether the member answered a part themselves: a pick, words, files or a model held on it. Read through the signal, so
 * the recommended option pressed (the same answer as before) turns it into theirs at once.
 */
export function chosenHere(ask: string, part: Row): boolean {
  const h = heldOf(ask, str(part.id));
  return h.picked !== undefined || !!h.words?.trim() || !!h.files?.length || h.model !== undefined;
}

/** The kinds whose answer is the whole of what is decided: nothing they would do is left unread in one line. */
const WHOLE = new Set(["choice", "pick", "text", "model"]);
export const saysItAll = (part: Row): boolean => WHOLE.has(str((part.spec as Row | undefined)?.kind));

/** What sending `n` answers says: that they are the asker's own recommendations, while none is the member's. */
export const sendLabel = (n: number, recommended: boolean): string => (recommended && n > 0 ? t("asks.gl.sendRecommended", { n }) : n === 1 ? t("asks.ques.send1") : t("asks.bundle.send", { n }));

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
