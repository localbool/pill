// Money, said first and at its own size wherever a yes would spend it: the amount, then who it goes to and how often. One
// drawing for a spend on the ask's page and on its card in a thread, and for a pre-flight approval with a total.

import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { cap, str } from "../ui";

export function Money(props: { amount: string; to?: string; often?: string; item?: string }): JSX.Element {
  return (
    <div class="amn">
      <p class="amn-a num">
        <b>{props.amount}</b>
        <Show when={props.often}>
          <span class="amn-o">{cap(str(props.often).replace(/_/g, " "))}</span>
        </Show>
      </p>
      <Show when={props.to}>
        <p class="amn-t">{props.to}</p>
      </Show>
      <Show when={props.item}>
        <p class="amn-i">{props.item}</p>
      </Show>
    </div>
  );
}
