// The last screen: what the workspace has now, each with its way back, and into Pill.

import { For, Show, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { sessionsWord } from "../../memory/count";
import { harnessName, str } from "../../ui";
import { openNewProject } from "../../project/newProjectState";
import type { OnboardingStep } from "../data";
import type { Setup } from "../live";
import { and } from "../state";
import { Go } from "../parts";
import { arrive } from "./arrive";
import { allowedWords } from "./mac";
import { Pane } from "./parts";
import type { Take } from "./take";
import { t } from "../../i18n/t";
import "../../i18n/catalogs/en/onboarding";

/** Once the app has come in: a sheet over it any sooner would hide the arrival. */
const AFTER_MS = 1150;

export function Ready(props: { s: Setup; take: Take; /** Past sessions are a step of this guide. */ memory: boolean; /** This Mac's permissions are a step of this guide. */ mac: boolean }): JSX.Element {
  const s = props.s;
  const runs = () => s.ready().map((h) => harnessName(str(h.name)));
  const others = () => s.others().map((d) => str(d.name) || t("onboarding.aDevice"));
  const home = { project: null, screen: { kind: "none" } } as const;
  const allowed = () => allowedWords(s.mac.rows());
  // Found only after its step was passed by: offered here, but never coming in under the person.
  const late = untrack(() => s.memory.listed() === true);
  const past = () => (s.memory.taken() ? sessionsWord(s.memory.taken()) : "");
  /** Every row of it is in: nothing is left to do there. */
  const whole = () => s.memory.rows().every((r) => r.now.state !== "new");
  const rows = (): Array<{ id: string; k: string; v: string; to: OnboardingStep; none: string; some?: string; aria: string }> =>
    [
      { id: "runs", k: t("onboarding.ready.runsOn"), v: and(runs()), to: "harnesses", none: t("onboarding.step.connect"), aria: runs().length ? t("onboarding.ready.changeRunsOn") : t("onboarding.check.harness") },
      ...(props.memory || late ? [{ id: "memory", k: t("common.memory"), v: past(), to: "memory" as const, none: t("onboarding.memory.import"), some: whole() ? "" : t("onboarding.ready.importMore"), aria: past() ? t("onboarding.ready.importMoreLabel") : t("onboarding.ready.importLabel") }] : []),
      ...(props.mac ? ([{ id: "mac", k: t("onboarding.ready.mac"), v: allowed(), to: "permissions" as const, none: t("common.allow"), aria: allowed() ? t("onboarding.ready.changeMac") : t("onboarding.ready.allowMac") }]) : []),
      { id: "phone", k: t("onboarding.step.phone"), v: and(others()), to: "devices", none: t("common.add"), aria: others().length ? t("onboarding.ready.changeDevices") : t("onboarding.ready.addPhone") },
    ];
  return (
    <Pane
      h={runs().length ? t("onboarding.ready.named", { name: s.name() }) : t("onboarding.ready.almost")}
      acts={
        <>
          <button type="button" class="onb-btn pri onb-start" onClick={() => void arrive(props.take, home)}>
            {t("onboarding.ready.open")}
          </button>
          <Show when={runs().length}>
            <button type="button" class="onb-btn q" onClick={() => void arrive(props.take, home).then((how) => how && setTimeout(openNewProject, how === "comes" ? AFTER_MS : 0))}>
              {t("onboarding.ready.project")}
            </button>
          </Show>
        </>
      }
    >
      <dl class="ofl-kv">
        <For each={rows()} keyed={(r) => r.id}>
          {(r) => (
            <div>
              <dt>{r().k}</dt>
              <dd class={r().v ? undefined : "none"}>
                <bdi>{r().v || t("onboarding.ready.notYet")}</bdi>
              </dd>
              <Show when={!r().v || r().some !== ""}>
                <dd>
                  <Go step={r().to} class="onb-btn sm" label={r().aria}>
                    {r().v ? (r().some ?? t("common.change")) : r().none}
                  </Go>
                </dd>
              </Show>
            </div>
          )}
        </For>
      </dl>
    </Pane>
  );
}
