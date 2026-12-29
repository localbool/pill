// What every screen of the rebuilt guide stands in: its words, what there is to do, and its actions, always in that
// order and on one edge. The heading is the guide's one `h1`, focused on each move.

import { Show, createEffect } from "solid-js";
import type { Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";

/** A press this soon after a button came to say something else was meant for what it said before. */
export const SAME_PRESS_MS = 600;
/**
 * Whether a press now was meant for what the button said before: told by `says`, what it does now. `came`: its screen
 * coming in counts too, where a second press on the last screen's button would land on this one.
 */
export function useSamePress(says: Accessor<unknown>, came = false): () => boolean {
  let turned = came ? performance.now() : -Infinity;
  createEffect(says, (now, was) => {
    if (was !== undefined && now !== was) turned = performance.now();
  });
  return () => performance.now() - turned < SAME_PRESS_MS;
}

/** `coming`: it is on its way in, over what is still leaving (flow.css). */
export function Pane(props: { h: JSX.Element; lede?: JSX.Element; acts: JSX.Element; children?: JSX.Element; big?: boolean; coming?: boolean }): JSX.Element {
  return (
    <section class={{ "ofl-pane": true, big: !!props.big }} data-in={props.coming ? "" : undefined} aria-labelledby="onb-h">
      <div class="ofl-body">
        <h1 class="onb-h ofl-h" id="onb-h" tabindex="-1">
          {props.h}
        </h1>
        <Show when={props.lede}>
          <p class="ofl-lede">{props.lede}</p>
        </Show>
        {props.children}
      </div>
      <div class="onb-acts ofl-acts">{props.acts}</div>
    </section>
  );
}
