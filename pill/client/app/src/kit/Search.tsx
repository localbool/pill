// One search field (K3; ruling 43): a pill, --u-tap tall, on --u-step, a 16px magnifier, 12px inline padding. While it
// holds text it ends in "Clear search", a round press drawn 4px inside the field (24px under a mouse, 36px on the
// phone, where it takes a press over the field's whole height), its focus ring drawn on it. The press empties the
// field and leaves the caret in it. For the Wiki's list, Settings and the Files filter.

import { Show } from "solid-js";
import { isImeComposing } from "./ime";
import type { JSX } from "@solidjs/web";
import { Ic } from "../ui";
import { t } from "../i18n/t";
import "./frame";

export interface SearchProps {
  value: string;
  onInput: (text: string) => void;
  /** The field's name and its placeholder ("Search settings", "Filter"). */
  label: string;
  placeholder?: string;
  id?: string;
  class?: string;
  /** Enter in the field. */
  onEnter?: (text: string) => void;
  onKeyDown?: (e: KeyboardEvent) => void;
  ref?: (el: HTMLInputElement) => void;
  /** The list it narrows, for `aria-controls`. */
  controls?: string;
}

export function Search(props: SearchProps): JSX.Element {
  let input: HTMLInputElement | undefined;
  return (
    <div class={props.class ? `u-search ${props.class}` : "u-search"} role="search">
      <Ic i="i-search" class="u-ic" />
      <input
        ref={(el) => {
          input = el;
          props.ref?.(el);
        }}
        id={props.id}
        class="u-search-in"
        type="search"
        value={props.value}
        placeholder={props.placeholder ?? props.label}
        aria-label={props.label}
        aria-controls={props.controls}
        autocomplete="off"
        autocapitalize="off"
        autocorrect="off"
        spellcheck="false"
        enterkeyhint="search"
        onInput={(e) => props.onInput(e.currentTarget.value)}
        onKeyDown={(e) => {
          // A word still being picked: its Enter, its arrows and its Escape are the input method's.
          if (isImeComposing(e)) return;
          props.onKeyDown?.(e);
          if (e.defaultPrevented) return;
          if (e.key === "Enter" && props.onEnter) {
            e.preventDefault();
            props.onEnter(e.currentTarget.value);
          } else if (e.key === "Escape" && e.currentTarget.value) {
            // Escape empties a field that holds text, as the browser's own search field does; an empty one lets it pass.
            e.preventDefault();
            e.stopPropagation();
            props.onInput("");
          }
        }}
      />
      <Show when={props.value}>
        <button
          type="button"
          class="u-search-x"
          aria-label={t("common.kit.clearSearch")}
          title={t("common.kit.clearSearch")}
          onClick={() => {
            props.onInput("");
            input?.focus();
          }}
        >
          <Ic i="i-x" class="u-ic" />
        </button>
      </Show>
    </div>
  );
}
