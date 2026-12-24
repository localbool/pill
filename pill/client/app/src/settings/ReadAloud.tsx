// Settings, Read aloud: the voice and pace Play reads in, and whether it
// listens for the answer when it has read to the end. Voices are the
// device's own; one this device lacks reads in another of its own.
// A ledger section of Voice (section 7.12): flat rows, no boxed card.

import { Show, createMemo } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Switch as Toggle } from "@ui-sdk/solid/switch";
import { useModel } from "../model";
import { SelectIn, Why, uid, useAct } from "./Form";
import { canSpeak, speak, voices } from "../voice/speak";
import { readAloudOf, type ReadAloud } from "../voice/PlayAloud";
import { readAloudArgs } from "./readAloudArgs";
import { Btn } from "../kit/Button";
import { Row as LRow, Sec } from "../kit/Row";

const PACES = [
  { value: "0.8", name: "Slow" },
  { value: "1", name: "Normal" },
  { value: "1.25", name: "Quick" },
  { value: "1.5", name: "Fast" },
];

export function ReadAloudPart(): JSX.Element {
  const m = useModel();
  const now = () => readAloudOf(m.workspace());
  const act = useAct("Not saved");
  const ids = { t: uid("ra"), v: uid("rav"), p: uid("rap") };
  const options = createMemo(() => {
    const list = voices().map((v) => ({ value: v.name, name: `${v.name} (${v.lang})` }));
    const chosen = now().voice;
    if (chosen && !list.some((o) => o.value === chosen)) list.unshift({ value: chosen, name: `${chosen} (not on this device)` });
    return [{ value: "", name: "Device default" }, ...list];
  });
  // "Device default" is sent as "" (a `null` voice would keep the one held): `readAloudArgs`.
  const save = (patch: Partial<ReadAloud>) => act.act("workspace.set_read_aloud", { ...readAloudArgs(now(), patch) });
  const pace = () => PACES.find((p) => Number(p.value) === now().rate)?.value ?? String(now().rate);
  return (
    <Sec title="Read aloud" id={ids.t} class="u-set-sec">
      <Show when={canSpeak()} fallback={<p class="u-set-none">This device can't read aloud</p>}>
        <ul class="u-list">
          <li>
            {/* The voice and Try share the row's end; on a phone they go under its name, as wide as the column. */}
            <LRow
              class="u-set-in"
              name={<span id={ids.v}>Voice</span>}
              trail={
                <span class="u-set-acts">
                  <SelectIn id={ids.v} value={now().voice ?? ""} options={options()} disabled={act.busy()} onChange={(v) => void save({ voice: v || null })} />
                  <Btn onClick={() => speak("settings-try", "This is how replies will sound.", now(), () => {})}>Try</Btn>
                </span>
              }
            />
          </li>
          <li>
            <LRow
              name={<span id={ids.p}>Pace</span>}
              trail={
                <SelectIn id={ids.p} value={pace()} options={PACES.some((p) => p.value === pace()) ? PACES : [...PACES, { value: pace(), name: `${pace()}x` }]} disabled={act.busy()} onChange={(v) => void save({ rate: Number(v) })} />
              }
            />
          </li>
          <li>
            <LRow
              name="Listen for an answer"
              trail={
                <Toggle class="u-switch" checked={now().listen_after} aria-label="Listen for an answer" disabled={act.busy()} onCheckedChange={(v: boolean) => void save({ listen_after: v })}>
                  <i />
                </Toggle>
              }
            />
          </li>
        </ul>
      </Show>
      <Why why={act.why()} />
    </Sec>
  );
}
