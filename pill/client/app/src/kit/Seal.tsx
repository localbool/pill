// What was just connected, seated in its place with a tick (`kit/lockIn.ts` locks it in as it is first drawn): a phone
// paired, an integration or a channel connected, the setup finished. At rest it is a round of the control's tone with the
// thing's own icon in it. Decoration: the words beside it say what happened.

import { onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Ic } from "../ui";
import { lockIn } from "./lockIn";

export function Seal(props: {
  /** The thing's own icon. */
  children: JSX.Element;
  /** Drawn as it stands, with nothing played. */
  still?: boolean;
  /** Its words, to come up after it: read as it is drawn. */
  words?: () => ReadonlyArray<Element | null | undefined>;
  class?: string;
}): JSX.Element {
  let el: HTMLSpanElement | undefined;
  onSettled(() => {
    if (!props.still) return lockIn(el, (props.words?.() ?? []).filter((w): w is Element => !!w));
  });
  return (
    <span class={["seal", props.class].filter(Boolean).join(" ")} aria-hidden="true" ref={(e: HTMLSpanElement) => (el = e)}>
      <i class="seal-w" />
      <i class="seal-r" />
      <span class="seal-i">{props.children}</span>
      <span class="seal-k">
        <Ic i="i-check" class="ic" />
      </span>
    </span>
  );
}
