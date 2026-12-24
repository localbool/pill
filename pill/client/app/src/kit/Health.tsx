// A state word and a health line (spec 5.1; K2; rulings 37 and 46).
//
// The weight of a state word says whether it stands in the way: a state that needs the person is in the name's weight
// and the text colour; a quiet one is in the second colour. The colour says whether it is broken or waits on the
// member: the fault colour on the word or on the icon, never both. "Limited", "Link expired", "Missed" and an optional
// permission not given pass by themselves: never a fault.
//
// A health line (K2): a 16px icon, the word, a quiet detail, the fault colour on the icon only. For Routines, the
// channel row, the wizard's fault line, Settings and the thread.

import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Ic } from "../ui";
import "./frame";

export function StateWord(props: { word: string; stands?: boolean; fault?: boolean; class?: string }): JSX.Element {
  return (
    <span class={props.class ? `u-state ${props.class}` : "u-state"} data-stands={props.stands ? "" : undefined} data-fault={props.fault ? "" : undefined}>
      {props.word}
    </span>
  );
}

export function Health(props: { icon: string; word: string; detail?: string; fault?: boolean; stands?: boolean; class?: string; live?: boolean }): JSX.Element {
  return (
    <p
      class={props.class ? `u-health ${props.class}` : "u-health"}
      data-fault={props.fault ? "" : undefined}
      data-stands={props.stands ? "" : undefined}
      role={props.live ? "status" : undefined}
    >
      <Ic i={props.icon} class="u-ic" />
      <span class="u-health-w">{props.word}</span>
      <Show when={props.detail}>
        <span class="u-health-d" title={props.detail}>
          {props.detail}
        </span>
      </Show>
    </p>
  );
}
