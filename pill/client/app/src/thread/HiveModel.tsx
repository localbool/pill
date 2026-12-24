// A project whose Hive has no model (one made before a model could be picked, or its model removed): said in its
// discussions' composer, with the model picked right there. Its Hive's waiting messages go on once it has one.

import { Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { useModel } from "../model";
import { send } from "../sync";
import { ModelPicker } from "../kit/ModelPicker";
import { rowIn } from "../kit/modelPick";
import { str } from "../ui";
import { usePickerData } from "./pickerData";
import type { StartOn } from "./startOn";
import "../design/composer-model.css";

/** `start`: what new work starts on, offered in one press. */
export function HiveModel(props: { role: Row; start: StartOn | null }): JSX.Element {
  const data = usePickerData(useModel());
  const [fault, setFault] = createSignal("");
  const pick = (v: { model: string | null; harness: string | null; effort: string | null }) => {
    if (!v.model) return;
    setFault("");
    send("role.update", { role: str(props.role.id), model: v.model, ...(v.harness ? { harness: v.harness } : {}), ...(v.effort ? { effort: v.effort } : {}) }).answer.then(
      (a) => void (!a.ok && setFault("Not saved")),
      () => setFault("Not saved"),
    );
  };
  const offered = () => (props.start ? (rowIn(data.index(), props.start)?.name ?? props.start.model) : "");
  return (
    <div class="cmp-model u-kit u-on-panel" role="group" aria-label="Hive's model">
      <span class="cmp-model-w">{fault() || "Hive has no model"}</span>
      <div class="cmp-model-a">
        <Show when={props.start}>
          {(s) => (
            <button type="button" class="u-btn pri" onClick={() => pick(s())}>
              Use {offered()}
            </button>
          )}
        </Show>
        <ModelPicker rows={data.baseRows} index={data.index} favs={data.favs} iconOf={data.iconOf} value={{ model: null, harness: null, effort: null }} none="Pick model" label="Hive's model: Pick model" allowSpeed={false} onChange={pick} />
      </div>
    </div>
  );
}
