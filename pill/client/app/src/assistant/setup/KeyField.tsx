// One field of step 2 (7.7; 8.2): a key the owner pastes, or a setting, as the catalog declares it (its label, hint,
// placeholder and kind). A key is never held by the page: its words live in the input alone, are read from it only
// when the command that carries them is sent (`ConnectStep`), and are never stored, logged or put in an address. It
// shows discs whenever it is not focused. A setting with `options` is the native select (ruling 41).
//
// A trouble sits at the field (`error`): its sentence under it, `aria-invalid` on it, and the focus lands there when
// it is the first (`checkTrouble`).

import { Show, createEffect, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { isImeComposing } from "../../kit/ime";
import { fieldId } from "../../kit/Field";
import { toast } from "../../kit/Toast";
import { Select } from "../../Select";
import { Ic } from "../../ui";
import { WORDS, lc } from "./setupWords";
import type { SettingField } from "./setupWords";

export interface KeyFieldProps {
  name: string;
  label: string;
  /** A key (`secret`, `oauth`): never kept by the page, discs when not focused, Paste and Clear inside. */
  secret: boolean;
  /** The setting's kind (`phone`, `url`, `text`), for the keyboard a phone brings up. */
  kind?: string;
  hint?: string | null;
  placeholder?: string | null;
  error?: string;
  /** A setting's value; a key has none here. */
  value?: string;
  options?: SettingField["options"];
  required?: boolean;
  /** While a check is out the fields are read only. */
  readOnly?: boolean;
  onInput: (v: string) => void;
  /** The input, so the page reads a key at the moment it sends it, and moves the focus to a field at fault. */
  register?: (el: HTMLInputElement | HTMLSelectElement | null) => void;
  /** Enter in the field. */
  onEnter?: (el: HTMLInputElement) => void;
}

/** How a setting's kind is typed: a phone number, a web address, or words. */
const typeOf = (kind?: string) => (kind === "phone" ? "tel" : kind === "url" ? "url" : "text");

export function KeyField(props: KeyFieldProps): JSX.Element {
  const id = fieldId("uw-k");
  const [focused, setFocused] = createSignal(false);
  // Only whether the field holds anything, for its Paste or Clear: never what it holds.
  const [filled, setFilled] = createSignal(false);
  let input: HTMLInputElement | undefined;
  const said = () => props.error || props.hint || "";
  const typed = (v: string) => {
    setFilled(!!v);
    props.onInput(props.secret ? "" : v);
  };
  // A setting's value is written into its input only when it changes, never as a JSX `value` binding: Solid writes a
  // bound `value` again on every re-run of the input's other bindings (its type, hint, error, read only), and the page
  // re-runs them as the owner types, so a key's input (bound to nothing) would be emptied as it is typed in.
  createEffect(
    () => (props.secret ? null : (props.value ?? "")),
    (v) => {
      if (v !== null && input && input.value !== v) input.value = v;
    },
  );
  const pasteOrClear = async () => {
    if (!input) return;
    if (input.value) input.value = "";
    else {
      try {
        input.value = (await navigator.clipboard.readText()).trim();
      } catch {
        toast({ text: WORDS.pasteRefused, tone: "fault" });
      }
    }
    typed(input.value);
    input.focus();
  };
  return (
    <div class="u-field uw-field" data-uw-field={props.name} data-state={props.error ? "error" : undefined}>
      <Show
        when={props.options}
        fallback={
          <>
            <label for={id}>{props.label}</label>
            <span class={props.secret ? "uw-in uw-in-k" : "uw-in"}>
              <input
                id={id}
                class={props.secret ? "u-input mono uw-secret" : "u-input"}
                // Discs whenever it is not focused; the words show only while it is being typed in.
                type={props.secret ? (focused() ? "text" : "password") : typeOf(props.kind)}
                inputmode={props.kind === "phone" ? "tel" : props.kind === "url" ? "url" : "text"}
                placeholder={props.placeholder ?? undefined}
                readonly={props.readOnly}
                required={props.required}
                autocomplete={props.secret ? "off" : props.kind === "phone" ? "tel" : "off"}
                autocapitalize="off"
                autocorrect="off"
                spellcheck="false"
                enterkeyhint="go"
                data-1p-ignore=""
                data-lpignore="true"
                data-form-type="other"
                aria-invalid={props.error ? "true" : undefined}
                aria-describedby={said() ? `${id}-h` : undefined}
                ref={(el) => {
                  input = el;
                  props.register?.(el);
                }}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                onInput={(e) => typed(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || isImeComposing(e)) return;
                  e.preventDefault();
                  props.onEnter?.(e.currentTarget);
                }}
              />
              <Show when={props.secret}>
                <button type="button" class="uw-in-b" aria-label={`${filled() ? WORDS.clear : WORDS.paste} ${lc(props.label)}`} disabled={props.readOnly} onClick={() => void pasteOrClear()}>
                  {filled() ? WORDS.clear : WORDS.paste}
                </button>
              </Show>
            </span>
          </>
        }
      >
        {(options) => (
          <>
            <label for={id}>{props.label}</label>
            <Select
              id={id}
              value={props.value ?? options()[0]?.value ?? ""}
              options={options().map((o) => ({ value: o.value, name: o.label }))}
              disabled={props.readOnly}
              aria-describedby={said() ? `${id}-h` : undefined}
              ref={(el) => props.register?.(el)}
              onChange={(v) => props.onInput(v)}
            />
          </>
        )}
      </Show>
      <p class="u-field-h" id={`${id}-h`} role={props.error ? "alert" : undefined}>
        <Show when={props.error}>
          <Ic i="i-fault" class="u-ic" />
        </Show>
        {said()}
      </p>
    </div>
  );
}
