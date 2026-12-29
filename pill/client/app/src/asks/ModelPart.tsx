// A `model` part (Interactive Asks, slice 2; spec Pillar 1): an agent asks the member to pick a model, harness and
// effort with Pill's one picker (`kit/ModelPicker.tsx`), its suggestion already chosen. Under the question, the reason
// for the suggestion in one quiet line, then the picker's chip; "Use default" heads the list where the part allows no
// model. What is picked is held with the part (`held.ts`: `model`), so the card and Inbox show the same pick and
// a refused answer comes back as it was. The answer is `{ kind: "model", model }` (`askEdits.ts`'s `modelAnswer`).

import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { useModel } from "../model";
import { ModelPicker } from "../kit/ModelPicker";
import { speedWord } from "../kit/modelPick";
import type { PickValue } from "../kit/modelPick";
import { usePickerData } from "../thread/pickerData";
import { heldOf, hold } from "./held";
import { allowsClear, suggestedOf } from "./askEdits";
import type { ModelPick } from "./askEdits";
import "../design/asks-interactive.css";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";
import { joinFacts, labelled } from "../i18n/join";

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const spec = (p: Row) => (p.spec ?? {}) as Row;

/** What a picked "no model" reads as, where the part allows it. */
export const USE_DEFAULT = (): string => t("asks.useDefault");

/** The model shown as chosen: the member's pick (none: Use default), else the asker's suggestion. */
export function modelShown(ask: string, part: Row): ModelPick | null {
  const h = heldOf(ask, str(part.id));
  return h.model !== undefined ? h.model : suggestedOf(part);
}

/**
 * The part's picker, its why above it. A pick is held at once; nothing is sent until the member sends the answer.
 * `disabled` while its answer is on its way.
 */
export function ModelChoice(props: { ask: string; part: Row; id: string; disabled?: boolean; fault?: boolean }): JSX.Element {
  const data = usePickerData(useModel());
  const pid = () => str(props.part.id);
  const why = () => str(spec(props.part).why).trim();
  const value = (): PickValue => {
    const v = modelShown(props.ask, props.part);
    return { model: v?.model ?? null, harness: v?.harness ?? null, effort: v?.effort ?? null, speed: v?.speed ?? null };
  };
  const suggested = () => {
    const s = suggestedOf(props.part);
    const v = modelShown(props.ask, props.part);
    return !!s && !!v && s.model === v.model && (s.harness ?? null) === (v.harness ?? null) && (s.effort ?? null) === (v.effort ?? null) && !v.speed;
  };
  const pick = (v: PickValue) => {
    // Use default: no model at all, where the part allows it.
    if (!v.model) return hold(props.ask, pid(), { model: allowsClear(props.part) ? null : undefined, picked: [], open: false, why: "" });
    // A speed only as the member picks it here (Standard: none).
    hold(props.ask, pid(), { model: { model: v.model, harness: v.harness ?? null, effort: v.effort ?? null, ...(v.speed ? { speed: v.speed } : {}) }, picked: [], open: false, why: "" });
  };
  const question = () => str(spec(props.part).question).trim() || t("asks.w.model");
  /**
   * Use default picked: said only once the member chose it (as `modelAnswer` holds it), never before. With no suggestion
   * and nothing picked, the chip asks for a model, and the part counts as unanswered everywhere it is read.
   */
  const chosenDefault = () => allowsClear(props.part) && heldOf(props.ask, pid()).model === null;
  return (
    <div class="aki-model" id={props.id} data-part={pid()}>
      <Show when={why()}>
        <p class="aki-why">{why()}</p>
      </Show>
      <div class="aki-model-c">
        <ModelPicker
          rows={data.baseRows}
          ready={data.ready}
          index={data.index}
          favs={data.favs}
          iconOf={data.iconOf}
          value={value()}
          none={chosenDefault() ? USE_DEFAULT() : t("asks.w.chooseModel")}
          clear={allowsClear(props.part) ? USE_DEFAULT() : undefined}
          disabled={props.disabled}
          fault={props.fault && !value().model && !chosenDefault()}
          label={(v, r) => labelled(question(), joinFacts([v.model ? (r ? (r.name ?? r.model) : v.model) : chosenDefault() ? USE_DEFAULT() : t("asks.w.chooseModel"), v.model && v.effort ? v.effort : "", v.model ? speedWord(v.speed) : ""].filter(Boolean)))}
          onChange={pick}
        />
        <Show when={suggested()}>
          <span class="aki-tag">{t("asks.suggested")}</span>
        </Show>
      </div>
    </div>
  );
}
