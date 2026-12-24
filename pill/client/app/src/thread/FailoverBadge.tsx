// A failover chain's two drawn parts: how many cloud sandboxes stand behind the first, as a small pill beside its name
// (`+3 failovers`; `+3` where the choice line is short of room, picker-rows.css), and, where there is a line for it,
// which they are in order (`→ Lab → boat.dev`). Styles: kit/model-picker.css.

import { For } from "solid-js";
import type { JSX } from "@solidjs/web";
import { failoverCount, failoverNoun } from "./failover";

/** The count. Never said to a screen reader: what holds it names the whole order. */
export function FailoverBadge(props: { count: number }): JSX.Element {
  return (
    <span class="u-mp-place-b" aria-hidden="true">
      {failoverCount(props.count)}
      <span class="u-mp-place-bw">{` ${failoverNoun(props.count)}`}</span>
    </span>
  );
}

/** The ones behind the first, in order, each kept with the arrow that leads to it when the line wraps. */
export function FailoverOrder(props: { failovers: readonly string[]; class?: string }): JSX.Element {
  return (
    <span class={props.class ? `u-mp-order ${props.class}` : "u-mp-order"}>
      <For each={props.failovers}>
        {(name) => (
          <span>
            <span>→</span>
            {` ${name} `}
          </span>
        )}
      </For>
    </span>
  );
}
