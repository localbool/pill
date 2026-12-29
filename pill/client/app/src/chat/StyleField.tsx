// A Style row (board 16a's style part, round 42; section 7.8, How it writes):
// its label, then a chip with the preset that opens a picker of Texting,
// Casual, Direct and Custom, each its name with its sample as a second line
// under it (K15), "Custom" with "Your own instructions", the chosen one with a
// check. All four on every channel. With Custom a row "Instructions" stands
// under the choice, saying "Not in use until it has words." until it has some
// (the hub refuses Custom without them). A contact's row ("How it writes to
// you") starts the list with "As channel, {style}", which carries that style's
// sample. When the plugin lists voices a Voice row follows, in the same grid.
//
// The Voice row is a free-text field, not the picker the board draws: the
// record says only whether a plugin lists voices (`offers.voices`), never
// their names, so there is nothing to pick from. It becomes a picker once
// the plugin row carries the names.

import { For, Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Listbox, ListboxItem } from "@ui-sdk/solid/listbox";
import { Popover, PopoverContent, PopoverTrigger } from "@ui-sdk/solid/popover";
import { isImeComposing } from "../kit/ime";
import { phone } from "../route";
import { Ic } from "../ui";
import { DEFAULT_PRESET, PRESETS, presetName } from "./chat";
import type { Preset, Style } from "./chat";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/assistant";

const AS = "as_channel";

/** Custom chosen with no words yet: said under "Instructions". */
export const NOT_IN_USE = (): string => t("assistant.style.notInUse");

/** A preset's sample, the second line under its name in the menu (K15). */
export const sampleOf = (p: string | null | undefined): string => (PRESETS.find((x) => x.value === p) ?? PRESETS.find((x) => x.value === DEFAULT_PRESET))!.example;

/** The first choice of a contact's row: "As channel, Casual". */
export const asChannel = (inherits: Style | null | undefined): string => t("assistant.style.asChannel", { style: presetName(inherits?.preset) });

let made = 0;

export function StyleField(props: {
  /** Its own style; none: the channel's (with `inherits`), or texting, the default. */
  value: Style | null;
  /** A contact's row: As channel is a choice, and what it is. */
  inherits?: Style;
  /** Whose style it is, for the picker's name. */
  of: string;
  /** The row's label: Style, unless said. */
  label?: string;
  onChange: (style: Style | null) => void;
  /** A voice row, when the plugin lists voices. */
  voice?: { value: string; onChange: (voice: string | null) => void };
}): JSX.Element {
  const hintId = `styh-${++made}`;
  // Custom picked with no words yet is shown, and sent once it has them.
  const [pending, setPending] = createSignal<Preset | null>(null);
  const shown = (): Preset | typeof AS => pending() ?? props.value?.preset ?? (props.inherits ? AS : DEFAULT_PRESET);
  const label = () => (shown() === AS ? asChannel(props.inherits) : presetName(shown()));
  const words = () => (props.value?.preset === "custom" ? (props.value.instructions ?? "").trim() : "");
  const pick = (v: string | null) => {
    if (!v || v === shown()) return;
    if (v === AS) {
      setPending(null);
      props.onChange(null);
    } else if (v === "custom") {
      const words = props.value?.instructions?.trim();
      if (words) {
        setPending(null);
        props.onChange({ preset: "custom", instructions: words });
      } else setPending("custom");
    } else {
      setPending(null);
      props.onChange({ preset: v as Preset });
    }
  };
  const saveWords = (el: HTMLTextAreaElement) => {
    const words = el.value.trim();
    if (!words) return;
    if (words === props.value?.instructions && props.value?.preset === "custom") return;
    setPending(null);
    props.onChange({ preset: "custom", instructions: words });
  };
  return (
    <div class="styf">
      <span class="styk" aria-hidden="true">
        {props.label ?? t("assistant.style.name")}
      </span>
      <div class="styv">
        <Popover>
          <PopoverTrigger class="chip styc" aria-label={t("assistant.style.forIs", { who: props.of, style: label() })}>
            {label()}
            <Ic i="i-down" class="ic s" />
          </PopoverTrigger>
          <PopoverContent class={phone() ? "pkp styp upop pksh" : "pkp styp upop"} side="bottom" align="start" sideOffset={4} collisionPadding={8} aria-label={t("assistant.style.for", { who: props.of })}>
            <div class="pkr styr">
              <Listbox class="pkl stylb" aria-label={t("assistant.style.name")} value={shown()} onValueChange={pick}>
                <Show when={props.inherits}>
                  <ListboxItem value={AS}>
                    <span class="styn">
                      <span class="pkn">{asChannel(props.inherits)}</span>
                      <span class="sr">, </span>
                      <span class="styx">{sampleOf(props.inherits?.preset)}</span>
                    </span>
                    <Ic i="i-check" class="ic s ndck" />
                  </ListboxItem>
                </Show>
                <For each={PRESETS}>
                  {(p) => (
                    <ListboxItem value={p.value}>
                      <span class="styn">
                        <span class="pkn">{p.name}</span>
                        <span class="sr">, </span>
                        <span class="styx">{p.example}</span>
                      </span>
                      <Ic i="i-check" class="ic s ndck" />
                    </ListboxItem>
                  )}
                </For>
              </Listbox>
            </div>
          </PopoverContent>
        </Popover>
      </div>
      <Show when={shown() === "custom"}>
        <span class="styk" aria-hidden="true">
          {t("assistant.style.instructions")}
        </span>
        <div class="styv">
          <textarea
            class="stya"
            aria-label={t("assistant.style.instructionsFor", { who: props.of })}
            aria-describedby={words() ? undefined : `${hintId}`}
            placeholder={t("assistant.style.own")}
            value={words()}
            onBlur={(e) => saveWords(e.currentTarget)}
          />
          <Show when={!words()}>
            <p class="styh" id={hintId}>
              {NOT_IN_USE()}
            </p>
          </Show>
        </div>
      </Show>
      <Show when={props.voice}>
        <span class="styk" aria-hidden="true">
          {t("assistant.style.voice")}
        </span>
        <div class="styv">
          <label class="fld">
            <span class="sr">{t("assistant.style.voiceFor", { who: props.of })}</span>
            <input
              type="text"
              value={props.voice!.value}
              placeholder={t("assistant.style.pluginOwn")}
              autocomplete="off"
              autocorrect="off"
              spellcheck="false"
              onBlur={(e) => {
                const v = e.currentTarget.value.trim();
                if (v !== props.voice!.value) props.voice!.onChange(v || null);
              }}
              onKeyDown={(e) => e.key === "Enter" && !isImeComposing(e) && e.currentTarget.blur()}
            />
          </label>
        </div>
      </Show>
    </div>
  );
}
