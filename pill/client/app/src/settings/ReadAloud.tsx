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
import "../i18n/catalogs/en/settings";
import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";

const PACES = [
  { value: "0.8", get name() { return t("settings.readAloud.slow"); } },
  { value: "1", get name() { return t("settings.readAloud.normal"); } },
  { value: "1.25", get name() { return t("settings.readAloud.quick"); } },
  { value: "1.5", get name() { return t("settings.readAloud.fast"); } },
];

export function ReadAloudPart(): JSX.Element {
  const m = useModel();
  const now = () => readAloudOf(m.workspace());
  const act = useAct(() => t("settingsInline.settings.notSaved"));
  const ids = { t: uid("ra"), v: uid("rav"), p: uid("rap") };
  const options = createMemo(() => {
    const list = voices().map((v) => ({ value: v.name, name: `${v.name} (${v.lang})` }));
    const chosen = now().voice;
    if (chosen && !list.some((o) => o.value === chosen)) list.unshift({ value: chosen, name: t("settings.readAloud.notDevice", { chosen }) });
    return [{ value: "", name: t("settings.readAloud.deviceDefault") }, ...list];
  });
  // "Device default" is sent as "" (a `null` voice would keep the one held): `readAloudArgs`.
  const save = (patch: Partial<ReadAloud>) => act.act("workspace.set_read_aloud", { ...readAloudArgs(now(), patch) });
  const pace = () => PACES.find((p) => Number(p.value) === now().rate)?.value ?? String(now().rate);
  return (
    <Sec title={t("settings.readAloud.readAloud")} id={ids.t} class="u-set-sec">
      <Show when={canSpeak()} fallback={<p class="u-set-none">{t("settings.readAloud.deviceCantReadAloud")}</p>}>
        <ul class="u-list">
          <li>
            {/* The voice and Try share the row's end; on a phone they go under its name, as wide as the column. */}
            <LRow
              class="u-set-in"
              name={<span id={ids.v}>{t("settings.readAloud.voice")}</span>}
              trail={
                <span class="u-set-acts">
                  <SelectIn id={ids.v} value={now().voice ?? ""} options={options()} disabled={act.busy()} onChange={(v) => void save({ voice: v || null })} />
                  <Btn onClick={() => speak("settings-try", t("settings.readAloud.howRepliesWillSound"), now(), () => {})}>{t("settings.readAloud.try")}</Btn>
                </span>
              }
            />
          </li>
          <li>
            <LRow
              name={<span id={ids.p}>{t("settings.readAloud.pace")}</span>}
              trail={
                <SelectIn id={ids.p} value={pace()} options={PACES.some((p) => p.value === pace()) ? PACES : [...PACES, { value: pace(), name: `${pace()}x` }]} disabled={act.busy()} onChange={(v) => void save({ rate: Number(v) })} />
              }
            />
          </li>
          <li>
            <LRow
              name={t("settings.readAloud.listenAnswer")}
              trail={
                <Toggle class="u-switch" checked={now().listen_after} aria-label={t("settings.readAloud.listenAnswer")} disabled={act.busy()} onCheckedChange={(v: boolean) => void save({ listen_after: v })}>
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
