// The last screen: what the workspace has now, each with its way back, and into Pill.

import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { harnessName, str } from "../../ui";
import { openNewProject } from "../../project/newProjectState";
import type { Setup } from "../live";
import { and } from "../state";
import { Go } from "../parts";
import { arrive } from "./arrive";
import { allowedWords } from "./mac";
import { Pane } from "./parts";
import type { Take } from "./take";

/** Once the app has come in: a sheet over it any sooner would hide the arrival. */
const AFTER_MS = 1150;

export function Ready(props: { s: Setup; take: Take; /** This Mac's permissions are a step of this guide. */ mac: boolean }): JSX.Element {
  const s = props.s;
  const runs = () => s.ready().map((h) => harnessName(str(h.name)));
  const others = () => s.others().map((d) => str(d.name) || "A device");
  const home = { project: null, screen: { kind: "none" } } as const;
  const allowed = () => allowedWords(s.mac.rows());
  const rows = () =>
    [
      { k: "Runs on", v: and(runs()), to: "harnesses", none: "Connect", aria: runs().length ? "Change what it runs on" : "Connect a harness" },
      ...(props.mac ? ([{ k: "This Mac", v: allowed(), to: "permissions", none: "Allow", aria: allowed() ? "Change what Pill may do on this Mac" : "Allow Pill to use this Mac" }] as const) : []),
      { k: "Phone", v: and(others()), to: "devices", none: "Add", aria: others().length ? "Change devices" : "Add a phone" },
    ] as const;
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
              <dd>
                <Go step={r().to} class="onb-btn sm" label={r().aria}>
                  {r().v ? "Change" : r().none}
                </Go>
              </dd>
            </div>
          )}
        </For>
      </dl>
    </Pane>
  );
}
