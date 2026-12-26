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

/** Once the app has come in: a sheet over it any sooner would hide the arrival. */
const AFTER_MS = 1150;

export function Ready(props: { s: Setup; take: Take; /** Past sessions are a step of this guide. */ memory: boolean; /** This Mac's permissions are a step of this guide. */ mac: boolean }): JSX.Element {
  const s = props.s;
  const runs = () => s.ready().map((h) => harnessName(str(h.name)));
  const others = () => s.others().map((d) => str(d.name) || "A device");
  const home = { project: null, screen: { kind: "none" } } as const;
  const allowed = () => allowedWords(s.mac.rows());
  // Found only after its step was passed by: offered here, but never coming in under the person.
  const late = untrack(() => s.memory.listed() === true);
  const past = () => (s.memory.taken() ? sessionsWord(s.memory.taken()) : "");
  /** Every row of it is in: nothing is left to do there. */
  const whole = () => s.memory.rows().every((r) => r.now.state !== "new");
  const rows = (): Array<{ k: string; v: string; to: OnboardingStep; none: string; some?: string; aria: string }> =>
    [
      { k: "Runs on", v: and(runs()), to: "harnesses", none: "Connect", aria: runs().length ? "Change what it runs on" : "Connect a harness" },
      ...(props.memory || late ? [{ k: "Memory", v: past(), to: "memory" as const, none: "Import", some: whole() ? "" : "Import more", aria: past() ? "Import more past sessions" : "Import past sessions" }] : []),
      ...(props.mac ? ([{ k: "This Mac", v: allowed(), to: "permissions" as const, none: "Allow", aria: allowed() ? "Change what Pill may do on this Mac" : "Allow Pill to use this Mac" }]) : []),
      { k: "Phone", v: and(others()), to: "devices", none: "Add", aria: others().length ? "Change devices" : "Add a phone" },
    ];
  return (
    <Pane
      h={runs().length ? `${s.name()} is ready` : "Almost there"}
      acts={
        <>
          <button type="button" class="onb-btn pri onb-start" onClick={() => void arrive(props.take, home)}>
            Open Pill
          </button>
          <Show when={runs().length}>
            <button type="button" class="onb-btn q" onClick={() => void arrive(props.take, home).then((how) => how && setTimeout(openNewProject, how === "comes" ? AFTER_MS : 0))}>
              Start a project
            </button>
          </Show>
        </>
      }
    >
      <dl class="ofl-kv">
        <For each={rows()} keyed={(r) => r.k}>
          {(r) => (
            <div>
              <dt>{r().k}</dt>
              <dd class={r().v ? undefined : "none"}>
                <bdi>{r().v || "Not yet"}</bdi>
              </dd>
              <Show when={!r().v || r().some !== ""}>
                <dd>
                  <Go step={r().to} class="onb-btn sm" label={r().aria}>
                    {r().v ? (r().some ?? "Change") : r().none}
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
