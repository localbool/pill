// All clear: the last ask that waited has gone. The line that marked how far along the work was draws in to a point, the
// point is a tick, and the words come up after it. It breathes out, once, and is still. No sentence: what was done, as
// counts, and what else is in the Inbox.

import { For, Show, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Ic } from "../ui";
import { exhale } from "../kit/lockIn";
import { POP_MS, phoneTransitionRunning } from "../shell/spatialTransition";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";

export function AllClear(props: {
  /** What was done, as counts; none for one ask answered by itself. */
  tokens?: readonly string[];
  /** Whether it stands alone in the Inbox: in the middle of it; else where the asks were, among what is left. */
  alone: boolean;
  /** Its heading, for the focus. */
  heading?: (el: HTMLHeadingElement) => void;
  children?: JSX.Element;
}): JSX.Element {
  let el: HTMLElement | undefined;
  // In, once a frame has been painted with it: its room may ease from then on (design/polish.css), never as the pane it
  // came with is told its width.
  onSettled(() => {
    let f = requestAnimationFrame(() => (f = requestAnimationFrame(() => el?.setAttribute("data-in", ""))));
    return () => cancelAnimationFrame(f);
  });
  onSettled(() => {
    if (!el) return;
    if (!phoneTransitionRunning()) return exhale(el);
    // A phone's slide back is still showing the ask leave: this comes after it, on a page that has come to rest.
    el.style.visibility = "hidden";
    let stop: (() => void) | undefined;
    const t = setTimeout(() => ((el!.style.visibility = ""), (stop = exhale(el))), POP_MS - 40);
    return () => (clearTimeout(t), stop?.());
  });
  return (
    <section class="rq-done aclr" data-alone={props.alone ? "" : undefined} aria-labelledby="rq-done-h" ref={(e: HTMLElement) => (el = e)}>
      <span class="aclr-mk" aria-hidden="true">
        <i class="aclr-ln" />
        <span class="aclr-d">
          <Ic i="i-check" class="ic" />
        </span>
      </span>
      <h2 class="rq-done-h" id="rq-done-h" tabindex="-1" ref={(e: HTMLHeadingElement) => props.heading?.(e)}>
        {t("asks.allClear")}
      </h2>
      <Show when={(props.tokens?.length ?? 0) > 0}>
        <ul class="rq-done-t" aria-label={t("asks.summary")}>
          <For each={props.tokens ?? []}>{(t) => <li class="num">{t}</li>}</For>
        </ul>
      </Show>
      <Show when={props.children}>
        {(acts) => <div class="rq-done-acts">{acts()}</div>}
      </Show>
    </section>
  );
}
