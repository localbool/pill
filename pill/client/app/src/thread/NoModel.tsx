// Nothing for a project's thread to run on, said over its composer with the model picked right there. The composer's own
// picker names no model in a project, so this is where one is set: on the role the thread runs as, whose waiting messages
// then go on, or on the thread itself where it runs as none. That role is Hive (made before a model could be picked, or
// its model removed) but in an older record, where a member's thread may hold a workspace role: a project's other roles
// run its tasks, which take no messages (`messageable.ts`).
//
// With no model to pick from yet, what to connect first stands in the picker's place. A new project's setup discussion
// waits here for either, and starts by itself (the runner's `setup_waits_for_a_model`).

import { Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { useModel } from "../model";
import { send } from "../sync";
import { ModelPicker } from "../kit/ModelPicker";
import { openSystem } from "../settings/state";
import type { HubSetup } from "../shell/hub";
import { rowIn } from "../kit/modelPick";
import { handOff } from "./handingOff";
import { sameTarget } from "./handoffHints";
import { cap, str } from "../ui";
import { usePickerData } from "./pickerData";
import type { StartOn } from "./startOn";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/composer";
import "../design/composer-model.css";

/** What is missing, in words: the role with no model, else that none is picked. */
export const noModelWords = (role: Row | null): string => (role ? t("composer.model.noneOf", { role: cap(str(role.name)) || t("composer.model.role") }) : t("composer.model.none"));

/** What is still to be connected (`hub.status`'s `setup.needs`), as the button that opens it says it; "" for nothing. */
export const connectWords = (needs: readonly string[]): string => (needs.includes("harness") ? t("composer.box.connectHarness") : needs.includes("account") ? t("composer.box.connectAccount") : "");

/** The model picked, told to the hub: on `role`, else on `thread` itself, whose words sent meanwhile wait for it as for a
 *  pick in the composer (`handingOff.ts`). Answers why it was not taken, null once it was. */
export function sendPick(role: Row | null, thread: string | null, v: { model: string; harness: string | null; effort: string | null }): Promise<string | null> {
  const on = { model: v.model, ...(v.harness ? { harness: v.harness } : {}), ...(v.effort ? { effort: v.effort } : {}) };
  const sent = role ? send("role.update", { role: str(role.id), ...on }) : send("thread.handoff", { thread: thread!, ...on });
  const answer = sent.answer.then(
    (a) => (a.ok ? null : cap(str((a as { reason?: unknown }).reason)) || t("composer.model.notSaved")),
    () => t("composer.model.notSaved"),
  );
  if (role) return answer;
  return handOff(thread!, answer, { from: { model: null, harness: null, effort: null }, to: { model: v.model, harness: v.harness, effort: v.effort }, same: sameTarget });
}

/** `start`: what new work starts on, offered in one press. `setup`: what the hub says is still to be connected. */
export function NoModel(props: { role: Row | null; thread: string | null; start: StartOn | null; setup: HubSetup }): JSX.Element {
  const data = usePickerData(useModel());
  const [fault, setFault] = createSignal("");
  const pick = (v: { model: string | null; harness: string | null; effort: string | null }) => {
    if (!v.model || (!props.role && !props.thread)) return;
    setFault("");
    void sendPick(props.role, props.thread, { ...v, model: v.model }).then((why) => void (why !== null && setFault(t("composer.model.notSaved"))));
  };
  const offered = () => (props.start ? (rowIn(data.index(), props.start)?.name ?? props.start.model) : "");
  const whose = () => (props.role ? t("composer.model.of", { role: cap(str(props.role.name)) || t("composer.model.role") }) : t("composer.model.model"));
  const some = () => data.baseRows().length > 0;
  // With nothing to pick from: what to connect; all connected and still nothing, where its models are.
  const connects = () => (some() ? "" : connectWords(props.setup.needs) || (props.start ? "" : t("composer.model.setUp")));
  // Drawn whole or not at all: until the hub has said what is missing, there is no way out to offer.
  const known = () => some() || !!props.start || props.setup.ready !== undefined || props.setup.needs.length > 0;
  return (
    <Show when={known()}>
      <div class="cmp-model u-kit u-on-panel" role="group" aria-label={whose()}>
        <span class="cmp-model-w">{fault() || noModelWords(props.role)}</span>
        <div class="cmp-model-a">
          <Show when={!connects() && props.start}>
            {(s) => (
              <button type="button" class="u-btn pri" onClick={() => pick(s())}>
                {t("composer.model.use", { name: offered() })}
              </button>
            )}
          </Show>
          <Show when={connects()}>
            <button type="button" class="u-btn pri" onClick={() => openSystem("Harnesses", null, true)}>
              {connects()}
            </button>
          </Show>
          <Show when={some()}>
            <ModelPicker rows={data.baseRows} ready={data.ready} index={data.index} favs={data.favs} iconOf={data.iconOf} value={{ model: null, harness: null, effort: null }} none={t("composer.model.pick")} label={t("composer.model.pickFor", { whose: whose() })} allowSpeed={false} onChange={pick} />
          </Show>
        </div>
      </div>
    </Show>
  );
}
