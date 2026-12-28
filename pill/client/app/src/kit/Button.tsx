// The kit's controls (spec 5.1): the pill-shaped button, the icon button, a chip, key caps and the spinner. Drawn by
// `design/unified.css` (`.u-btn`, `.u-ib`, `.u-chip`, `.u-kbd`, `.u-spin`); heights read `--u-tap`, so a finger on a
// tablet and the phone get 44px with no rule of their own. A control that cannot be pressed now is dimmed to 0.45 and
// says so to assistive technology (ruling 48): the native `disabled`.

import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Ic } from "../ui";
import { t } from "../i18n/t";
import "./frame";

export type BtnKind = "" | "pri" | "quiet" | "danger";

/** What a kit button passes on to its `<button>`. */
export interface ButtonBits {
  id?: string;
  class?: string;
  type?: "button" | "submit" | "reset";
  disabled?: boolean;
  title?: string;
  ref?: (el: HTMLButtonElement) => void;
  onClick?: (e: MouseEvent) => void;
  "aria-describedby"?: string;
  "aria-expanded"?: "true" | "false";
  "aria-haspopup"?: "dialog" | "menu" | "listbox" | "true";
  "aria-controls"?: string;
  "aria-busy"?: "true" | "false";
  /** K21: waits or cannot be pressed now, and keeps the focus: dimmed by `--u-dim`. A press is the caller's to ignore. */
  "aria-disabled"?: "true" | "false";
  "aria-label"?: string;
}

const kinds = (base: string, ...more: Array<string | false | undefined>) => [base, ...more].filter(Boolean).join(" ");

/** The kit's button: the grey pill; `pri` the one primary action, `quiet` no fill, `danger` the fault colour's words. */
export function Btn(props: ButtonBits & { kind?: BtnKind; icon?: string; wide?: boolean; children: JSX.Element }): JSX.Element {
  return (
    <button
      id={props.id}
      type={props.type ?? "button"}
      class={kinds("u-btn", props.kind, props.wide && "wide", props.class)}
      disabled={props.disabled}
      title={props.title}
      ref={(el) => props.ref?.(el)}
      onClick={(e) => props.onClick?.(e)}
      aria-label={props["aria-label"]}
      aria-describedby={props["aria-describedby"]}
      aria-expanded={props["aria-expanded"]}
      aria-haspopup={props["aria-haspopup"]}
      aria-controls={props["aria-controls"]}
      aria-busy={props["aria-busy"]}
      aria-disabled={props["aria-disabled"]}
    >
      <Show when={props.icon}>{(i) => <Ic i={i()} class="u-ic" />}</Show>
      <span>{props.children}</span>
    </button>
  );
}

/** An icon button: always named, by `label`, which is also its tip (as shipped: `aria-label` and `title`), or `tip`, where the label says to what (`Remove report.pdf`). */
export function IconBtn(props: Omit<ButtonBits, "title" | "aria-label"> & { icon: string; label: string; tip?: string; pressed?: boolean }): JSX.Element {
  return (
    <button
      id={props.id}
      type={props.type ?? "button"}
      class={kinds("u-ib", props.class)}
      disabled={props.disabled}
      aria-label={props.label}
      title={props.label}
      data-tip={props.tip}
      aria-pressed={props.pressed === undefined ? undefined : props.pressed ? "true" : "false"}
      ref={(el) => props.ref?.(el)}
      onClick={(e) => props.onClick?.(e)}
      aria-describedby={props["aria-describedby"]}
      aria-expanded={props["aria-expanded"]}
      aria-haspopup={props["aria-haspopup"]}
      aria-controls={props["aria-controls"]}
      aria-disabled={props["aria-disabled"]}
    >
      <Ic i={props.icon} class="u-ic" />
    </button>
  );
}

/** A chip: a label, small and quiet. Not a control. */
export function Chip(props: { icon?: string; children: JSX.Element; class?: string }): JSX.Element {
  return (
    <span class={kinds("u-chip", props.class)}>
      <Show when={props.icon}>{(i) => <Ic i={i()} class="u-ic" />}</Show>
      {props.children}
    </span>
  );
}

/** Key caps for a keyboard hint. The phone shows none. */
export function Kbd(props: { keys: readonly string[] }): JSX.Element {
  return (
    <kbd class="u-kbd">
      <For each={props.keys}>{(k) => <span>{k}</span>}</For>
    </kbd>
  );
}

/** The spinner, named for a screen reader. */
export function Spin(props: { label?: string }): JSX.Element {
  return (
    <span class="u-spin" role="status" aria-label={props.label ?? t("common.loading")}>
      <i />
    </span>
  );
}
