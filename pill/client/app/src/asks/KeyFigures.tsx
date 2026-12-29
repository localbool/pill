// What was measured, at the size it is read at: up to four short values side by side under Why, each value large, its name
// over it and its note under it. A longer list, or a value of several metrics, stays the table (`Figures.tsx`).

import { For } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { str } from "../ui";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";

/** The most that stand side by side. */
const MOST = 4;
/** A value read at a glance: a number with its unit, a word. */
const SHORT = 12;

export const isKeyFigures = (figures: readonly Row[]): boolean => figures.length > 1 && figures.length <= MOST && figures.every((f) => str(f.value).trim().length <= SHORT);

export function KeyFigures(props: { figures: readonly Row[] }): JSX.Element {
  return (
    <dl class="akf-k" aria-label={t("asks.led.measured")}>
      <For each={props.figures}>
        {(f) => (
          <div>
            <dt>{str(f.label)}</dt>
            <dd class="akf-kv num">{str(f.value)}</dd>
            <dd class="akf-kn num">{str(f.note)}</dd>
          </div>
        )}
      </For>
    </dl>
  );
}
