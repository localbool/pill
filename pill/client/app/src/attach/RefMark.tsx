// The mark a reference is drawn with beside its name, wherever it is listed: its kind's, and a View's own icon.

import { Show, createEffect } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Ic } from "../ui";
import { ViewIcon } from "../views/ViewIcon";
import type { ViewOwnIcon } from "../views/model";
import { entityOf, refOwn, refSymbol, resolveIds } from "./entities";

/** The stroke `symbol`, or the icon a View has of its own (`own`), drawn as the sidebar draws it. */
export function RefIcon(props: { symbol: string; own?: ViewOwnIcon | null; class?: string }): JSX.Element {
  const stroke = () => props.class ?? "ic s";
  return (
    <Show when={props.own} fallback={<Ic i={props.symbol} class={stroke()} />}>
      {(own) => <ViewIcon symbol={props.symbol} own={own()} class={stroke()} raised />}
    </Show>
  );
}

/** A reference's icon, a View's its own once known (asked of the hub when the device's copy does not hold it). */
export function RefMark(props: { kind: string; id: string; class?: string }): JSX.Element {
  createEffect(
    // Its id alone: read here, what is known of it (`entityOf`) would have every answer, a failed read's too, ask again.
    () => (props.kind === "view" ? props.id : null),
    (id) => {
      if (id && entityOf(id) === undefined) void resolveIds([id]);
    },
  );
  return <RefIcon symbol={refSymbol(props.kind, props.id)} own={refOwn(props.kind, props.id)} class={props.class} />;
}
