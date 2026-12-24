// Rows and lists (spec 5.1): a row (icon, name, second line, what trails, chevron), a list of them, a section with a
// heading, the one raised panel, and facts about one thing. A row is a link when it goes to an address, a button when
// a press does something, and plain otherwise. K5 (ruling 39): `current` says what kind of current it is: "page"
// where the row is a link to the address on show (a wiki page, a crumb), "true" where it marks the picked item of a
// list beside its detail (a task, a request).

import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Ic, iso } from "../ui";
import "./frame";

export type Current = "page" | "true" | boolean | null | undefined;

/** The `aria-current` a row writes (K5): "page", "true", or none. */
export function currentOf(c: Current): "page" | "true" | undefined {
  if (c === "page") return "page";
  return c === true || c === "true" ? "true" : undefined;
}

export interface RowProps {
  /** A sprite id, or a drawn mark. */
  icon?: string | JSX.Element;
  name: JSX.Element;
  second?: JSX.Element;
  /** At the row's end: a value, a state word, a control that is not the row's own press. */
  trail?: JSX.Element;
  /** A chevron after what trails: the row opens a page. */
  chevron?: boolean;
  href?: string;
  onClick?: (e: MouseEvent) => void;
  current?: Current;
  disabled?: boolean;
  /** The row's name for a screen reader, where its words do not say it all. */
  label?: string;
  class?: string;
  id?: string;
  ref?: (el: HTMLElement) => void;
}

/**
 * One row. What it is (a link, a button, plain) is decided once, as it is drawn, by whether `href` or `onClick` is
 * given then: a screen that changes that draws a new row (Review 1, M4).
 */
export function Row(props: RowProps): JSX.Element {
  const inner = () => (
    <>
      <Show when={props.icon}>{(i) => (typeof i() === "string" ? <Ic i={i() as string} class="u-ic" /> : (i() as JSX.Element))}</Show>
      <span class="u-row-t">
        <span class="u-row-n">{props.name}</span>
        <Show when={props.second}>
          <span class="u-row-s">{iso(props.second)}</span>
        </Show>
      </span>
      <Show when={props.trail || props.chevron}>
        <span class="u-row-e">
          {props.trail}
          <Show when={props.chevron}>
            <Ic i="i-chev" class="u-ic u-row-c" />
          </Show>
        </span>
      </Show>
    </>
  );
  const cls = () => (props.class ? `u-row ${props.class}` : "u-row");
  if (props.href !== undefined)
    return (
      <a
        class={cls()}
        id={props.id}
        href={props.disabled ? undefined : props.href}
        aria-disabled={props.disabled ? "true" : undefined}
        aria-current={currentOf(props.current)}
        aria-label={props.label}
        ref={(el) => props.ref?.(el)}
        onClick={(e) => {
          // A link that cannot be followed now does nothing at all.
          if (props.disabled) {
            e.preventDefault();
            return;
          }
          props.onClick?.(e);
        }}
      >
        {inner()}
      </a>
    );
  if (props.onClick)
    return (
      <button type="button" class={cls()} id={props.id} disabled={props.disabled} aria-current={currentOf(props.current)} aria-label={props.label} ref={(el) => props.ref?.(el)} onClick={(e) => props.onClick?.(e)}>
        {inner()}
      </button>
    );
  return (
    <div class={cls()} id={props.id} aria-current={currentOf(props.current)} aria-label={props.label} ref={(el) => props.ref?.(el)}>
      {inner()}
    </div>
  );
}

/**
 * A list of rows; `card` sets them in one panel (a settings group) on the desktop. Its children go straight into the
 * `<ul>`: a caller wraps each row in its own `<li>` (Review 1, M3). `FoldList` does that itself.
 */
export function List(props: { card?: boolean; label?: string; class?: string; children: JSX.Element }): JSX.Element {
  return (
    <ul class={["u-list", props.card ? "card u-on-panel" : "", props.class ?? ""].filter(Boolean).join(" ")} aria-label={props.label}>
      {props.children}
    </ul>
  );
}

/** A named group on a page: its heading in the second colour, then what it holds. */
export function Sec(props: { title?: string; id?: string; class?: string; children: JSX.Element }): JSX.Element {
  return (
    <section class={props.class ? `u-sec ${props.class}` : "u-sec"} aria-labelledby={props.title && props.id ? props.id : undefined}>
      <Show when={props.title}>
        <h2 id={props.id}>{props.title}</h2>
      </Show>
      {props.children}
    </section>
  );
}

/** The one raised surface. Never one inside another. */
export function Panel(props: { class?: string; children: JSX.Element }): JSX.Element {
  return <div class={props.class ? `u-panel u-on-panel ${props.class}` : "u-panel u-on-panel"}>{props.children}</div>;
}

/** Facts about one thing, each a name and what it is, with an optional line of help; `long` for a value of its own. */
export interface Fact {
  k: string;
  v: JSX.Element;
  help?: string;
  long?: boolean;
}
export function Facts(props: { facts: readonly Fact[]; label?: string }): JSX.Element {
  return (
    <dl class="u-facts" aria-label={props.label}>
      <For each={props.facts}>
        {(f) => (
          <div class={f.long ? "long" : undefined}>
            <dt>{f.k}</dt>
            <dd>{f.v}</dd>
            <Show when={f.help}>
              <dd class="u-facts-h">{f.help}</dd>
            </Show>
          </div>
        )}
      </For>
    </dl>
  );
}
