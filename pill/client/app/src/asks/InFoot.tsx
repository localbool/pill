// A part's own answers, drawn in its page's foot once that is there (`AskView.tsx`): one place to decide for every kind of
// ask. In a card (a thread's, the Inbox's) there is no foot, and they stand under what they answer.

import { Show } from "solid-js";
import { Portal, type JSX } from "@solidjs/web";

export function InFoot(props: { foot?: HTMLElement | null; when: boolean; children: JSX.Element }): JSX.Element {
  return (
    <Show when={props.when}>
      <Show when={props.foot} fallback={props.children}>
        {(foot) => <Portal mount={foot()}>{props.children}</Portal>}
      </Show>
    </Show>
  );
}
