// States every screen shares (spec 5.1; rulings 29, 30 and 44): nothing here yet, a load that failed with "Try again",
// skeleton lines while loading (flat bars, no shimmer), a note, and a live region that says what a press did.

import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Ic } from "../ui";
import { Btn } from "./Button";
import "./frame";

/** Nothing here: a title with no full stop (ruling 44), what it is about (`facts`, a token each), a sentence, and what to do. */
export function Empty(props: { title: string; text?: string; icon?: string; facts?: JSX.Element; actions?: JSX.Element; id?: string }): JSX.Element {
  return (
    <div class="u-empty u-kit">
      <Ic i={props.icon ?? "i-tip"} class="u-ic" />
      <h2 id={props.id && `${props.id}-t`}>{props.title}</h2>
      <Show when={props.facts}>
        <div class="u-empty-f">{props.facts}</div>
      </Show>
      <Show when={props.text}>
        <p id={props.id && `${props.id}-d`}>{props.text}</p>
      </Show>
      <Show when={props.actions}>
        <div class="u-empty-a">{props.actions}</div>
      </Show>
    </div>
  );
}

/**
 * What went wrong, inside the block it belongs to: one sentence, and "Try again" (rulings 29 and 30). `busy`: it is being
 * tried again with this still standing, so its button is dimmed and keeps the focus (K21); a press is the caller's to
 * ignore.
 */
export function Fail(props: { text: string; onRetry?: () => void; label?: string; busy?: boolean }): JSX.Element {
  return (
    <div class="u-fail u-kit" role="alert">
      <Ic i="i-fault" class="u-ic" />
      <p>{props.text}</p>
      <Show when={props.onRetry}>
        <Btn aria-busy={props.busy ? "true" : undefined} aria-disabled={props.busy ? "true" : undefined} onClick={() => props.onRetry!()}>
          {props.label ?? "Try again"}
        </Btn>
      </Show>
    </div>
  );
}

/** Loading: flat bars the size of what is coming. */
export function Skeleton(props: { lines?: number }): JSX.Element {
  return (
    <div class="u-sk" aria-hidden="true">
      <For each={Array.from({ length: props.lines ?? 3 }, (_, i) => i)}>{() => <i />}</For>
    </div>
  );
}

/** A note: a quiet line with its icon; `fault` puts the fault colour on the icon. */
export function Note(props: { icon?: string; fault?: boolean; children: JSX.Element }): JSX.Element {
  return (
    <p class={props.fault ? "u-note fault" : "u-note"}>
      <Ic i={props.icon ?? (props.fault ? "i-fault" : "i-tip")} class="u-ic" />
      <span>{props.children}</span>
    </p>
  );
}

/** A polite live region, not drawn: what a press did, said once. */
export function Live(props: { text: string; assertive?: boolean }): JSX.Element {
  return (
    <p class="u-sr" role={props.assertive ? "alert" : "status"} aria-live={props.assertive ? "assertive" : "polite"}>
      {props.text}
    </p>
  );
}
