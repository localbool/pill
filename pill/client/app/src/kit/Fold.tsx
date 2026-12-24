// A fold and a folding list (spec 5.1; K13; ruling 15).
//
// Fold: a line that opens to show more, on the library's Collapsible. Its chevron turns.
// FoldList: one list that shows five rows, then "Show N more", N being what it hides. A screen with its own rule gives
// `fold` and `least` (the Inbox never hides a single row: `least` 2). Once opened, the focus moves to the first row it
// showed, so a keyboard carries on where the button was.

import { For, Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/solid/collapsible";
import { Ic } from "../ui";
import { folded, showMore } from "./say";
import { Btn } from "./Button";
import "./frame";

export function Fold(props: { summary: JSX.Element; open?: boolean; onOpenChange?: (open: boolean) => void; class?: string; children: JSX.Element }): JSX.Element {
  const [own, setOwn] = createSignal(!!props.open);
  const open = () => (props.open === undefined || !props.onOpenChange ? own() : props.open);
  return (
    <Collapsible
      class={props.class ? `u-fold ${props.class}` : "u-fold"}
      open={open()}
      onOpenChange={(o: boolean) => {
        setOwn(o);
        props.onOpenChange?.(o);
      }}
    >
      <CollapsibleTrigger class="u-fold-t">
        <Ic i="i-chev" class="u-ic" />
        <span>{props.summary}</span>
      </CollapsibleTrigger>
      <CollapsiblePanel class="u-fold-b">{props.children}</CollapsiblePanel>
    </Collapsible>
  );
}

export interface FoldListProps<T> {
  items: readonly T[];
  children: (item: T, index: () => number) => JSX.Element;
  /** Rows shown while folded: five (ruling 15). */
  fold?: number;
  /** The fewest rows worth hiding behind the button. */
  least?: number;
  /** The button's words for N hidden; left out, "Show N more". */
  more?: (hidden: number) => string;
  label?: string;
  class?: string;
}

export function FoldList<T>(props: FoldListProps<T>): JSX.Element {
  const [open, setOpen] = createSignal(false);
  let list: HTMLUListElement | undefined;
  const cut = () => folded(props.items.length, open(), props.fold ?? 5, props.least ?? 1);
  const shown = () => props.items.slice(0, cut().shown);
  const more = () => {
    const at = cut().shown;
    setOpen(true);
    // The first row it showed takes the focus, or that row's first control.
    requestAnimationFrame(() => {
      const li = list?.children[at] as HTMLElement | undefined;
      const to = li?.matches("a, button, [tabindex]") ? li : li?.querySelector<HTMLElement>("a[href], button, [tabindex]");
      to?.focus();
    });
  };
  return (
    <div class={props.class ? `u-fold-list ${props.class}` : "u-fold-list"}>
      <ul class="u-list" aria-label={props.label} ref={(el) => (list = el)}>
        <For each={shown()}>{(item, i) => <li>{props.children(item, i)}</li>}</For>
      </ul>
      <Show when={cut().hidden > 0}>
        <Btn kind="quiet" class="u-more" onClick={more}>
          {(props.more ?? showMore)(cut().hidden)}
        </Btn>
      </Show>
    </div>
  );
}
