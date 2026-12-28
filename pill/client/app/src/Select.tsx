import { For, Show, createEffect, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Ic } from "./ui";
import { selectedLabel } from "./selectLabel";

export interface SelectOption {
  value: string;
  name: string;
  disabled?: boolean;
  /** The language its name is in, where that is not the page's. */
  lang?: string;
}

export interface SelectGroup {
  label: string;
  options: readonly SelectOption[];
}

export interface SelectProps {
  value: string;
  onChange: (value: string, el: HTMLSelectElement) => void;
  options?: readonly SelectOption[];
  groups?: readonly SelectGroup[];
  /** Selectable empty-value option placed first (e.g. "Every project", "Any task", "Workspace default"). */
  none?: string;
  /** Disabled empty-value placeholder shown when no current option matches (e.g. "Choose a provider"). */
  placeholder?: string;
  /** Disabled fallback option for a saved value that is no longer offered. */
  missing?: { value: string; name: string };
  id?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  title?: string;
  disabled?: boolean;
  /** Non-editable fixed value: suppresses the chevron and applies `data-fixed`. */
  fixed?: boolean;
  /**
   * The choice waits on the member and stops something until it is made (ruling 47): while no option matches the
   * value, its words ("Choose a provider") are in the fault colour. A choice that stops nothing leaves this out.
   */
  fault?: boolean;
  /** Extra class(es) on the outer wrapper `<span class="sel pd-sel ...">`. */
  class?: string;
  /** Extra class(es) on the inner `<select>`. */
  selectClass?: string;
  ref?: (el: HTMLSelectElement) => void;
  onKeyDown?: JSX.EventHandlerUnion<HTMLSelectElement, KeyboardEvent>;
  onPointerDown?: JSX.EventHandlerUnion<HTMLSelectElement, PointerEvent>;
  onBlur?: JSX.EventHandlerUnion<HTMLSelectElement, FocusEvent>;
}

/**
 * Whether `select` draws `words` cut short (an ellipsis): a finger's frame by its `.sel-v`, which says them; a mouse's
 * by the select's own text against the room its padding leaves (a select's scroll width never says its value overflows).
 * The words are laid out beside it in its own type, not measured on a canvas: a select as wide as its words
 * (`field-sizing: content`) leaves exactly their laid-out width, which a canvas's measure can overshoot by a pixel and
 * read as cut short. The room is the select's fractional width, never `clientWidth` (a whole number, rounded down).
 */
export function clipped(select: HTMLSelectElement, words: string): boolean {
  if (!words) return false;
  const v = select.parentElement?.querySelector<HTMLElement>(":scope>.sel-v");
  if (v && v.getClientRects().length > 0) return v.scrollWidth > v.clientWidth;
  const host = select.parentElement;
  if (!host) return false;
  const cs = getComputedStyle(select);
  const m = document.createElement("span");
  m.setAttribute("aria-hidden", "true");
  m.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;white-space:pre;inset-inline-start:0;top:0";
  m.style.fontStyle = cs.fontStyle;
  m.style.fontWeight = cs.fontWeight;
  m.style.fontSize = cs.fontSize;
  m.style.fontFamily = cs.fontFamily;
  m.style.fontStretch = cs.fontStretch;
  m.style.fontFeatureSettings = cs.fontFeatureSettings;
  m.style.fontKerning = cs.fontKerning;
  m.style.letterSpacing = cs.letterSpacing;
  m.style.wordSpacing = cs.wordSpacing;
  m.style.textTransform = cs.textTransform;
  m.textContent = words;
  host.append(m);
  const need = m.getBoundingClientRect().width;
  m.remove();
  const room = select.getBoundingClientRect().width - (parseFloat(cs.borderInlineStartWidth) || 0) - (parseFloat(cs.borderInlineEndWidth) || 0) - (parseFloat(cs.paddingInlineStart) || 0) - (parseFloat(cs.paddingInlineEnd) || 0);
  return need > room + 0.5;
}

/**
 * Shared native select control used across the app: pill-shaped, themed,
 * single chevron (`i-down`), desktop/phone-sized, with Solid 2.0 value sync
 * so async option updates always keep the active option selected. The one
 * picker of a single value (K12; ruling 41): the system's own list on both
 * frames; no screen draws its own drop-down for one value.
 */
export function Select(props: SelectProps): JSX.Element {
  let el: HTMLSelectElement | undefined;
  createEffect(
    () => [props.value, props.options, props.groups, props.none, props.placeholder, props.missing] as const,
    ([v]) => {
      if (el && el.value !== v) el.value = v;
    },
  );
  // The value as a tooltip only while the pill cuts it short, checked as a mouse comes over it: an untruncated select
  // with a `title` has a screen reader say its value twice (its value, then the same words as its description).
  const [cut, setCut] = createSignal(false);
  // Its words changed (a pick, an arrow key, options that came late): measured again, kept only under a pointer still on
  // it, so a value that now fits loses the tooltip at once and one now cut short gets it without leaving and coming back.
  createEffect(
    () => selectedLabel(props),
    (words) => {
      if (el && props.title === undefined) setCut(el.matches(":hover") && clipped(el, words));
    },
  );
  /** The option the control shows, where it is one of the list's: its name may be in a language of its own. */
  const shown = () => (props.options ?? []).find((o) => o.value === props.value) ?? (props.groups ?? []).flatMap((g) => g.options).find((o) => o.value === props.value);
  // An option that is offered and matches the value: until there is one, a `fault` choice says so.
  const chosen = () => {
    const v = props.value;
    if (!v) return props.none !== undefined;
    return (props.options ?? []).some((o) => o.value === v && !o.disabled) || (props.groups ?? []).some((g) => g.options.some((o) => o.value === v && !o.disabled));
  };
  return (
    <span class={props.class ? `sel pd-sel ${props.class}` : "sel pd-sel"} data-fixed={props.fixed ? "" : undefined} data-fault={props.fault && !chosen() ? "" : undefined}>
      <select
        ref={(node) => {
          el = node;
          props.ref?.(node);
        }}
        id={props.id}
        class={props.selectClass}
        aria-label={props["aria-label"]}
        aria-labelledby={props["aria-labelledby"]}
        aria-describedby={props["aria-describedby"]}
        title={props.title ?? ((cut() && selectedLabel(props)) || undefined)}
        value={props.value}
        disabled={props.disabled}
        onKeyDown={props.onKeyDown}
        onPointerDown={props.onPointerDown}
        onPointerEnter={(e) => {
          if (props.title === undefined) setCut(clipped(e.currentTarget, selectedLabel(props)));
        }}
        onPointerLeave={() => setCut(false)}
        onBlur={props.onBlur}
        onChange={(e) => props.onChange(e.currentTarget.value, e.currentTarget)}
      >
        <Show when={props.placeholder !== undefined}>
          <option value="" selected={props.value === ""} disabled>
            {props.placeholder}
          </option>
        </Show>
        <Show when={props.none !== undefined}>
          <option value="" selected={props.value === ""}>
            {props.none}
          </option>
        </Show>
        <For each={props.options ?? []}>
          {(o) => (
            <option value={o.value} lang={o.lang} disabled={o.disabled} selected={o.value === props.value}>
              {o.name}
            </option>
          )}
        </For>
        <For each={props.groups ?? []}>
          {(g) => (
            <optgroup label={g.label}>
              <For each={g.options}>
                {(o) => (
                  <option value={o.value} lang={o.lang} disabled={o.disabled} selected={o.value === props.value}>
                    {o.name}
                  </option>
                )}
              </For>
            </optgroup>
          )}
        </For>
        <Show when={props.missing}>
          {(m) => (
            <option value={m().value} selected={m().value === props.value} disabled>
              {m().name}
            </option>
          )}
        </Show>
      </select>
      {/* The choice in the interface's type on a finger's frame (r5c-polish.css); the desktop never shows it. */}
      {/* Dimmed with its select while it cannot be changed: said so (`data-disabled`) as the select says it by `:disabled`. */}
      <span class="sel-v" lang={shown()?.lang} aria-hidden="true" data-disabled={props.disabled ? "" : undefined}>
        {selectedLabel(props)}
      </span>
      <Show when={!props.fixed}>
        <Ic i="i-down" class="ic" />
      </Show>
    </span>
  );
}
