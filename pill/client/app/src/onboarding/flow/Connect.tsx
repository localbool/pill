// What it runs on: the harnesses a connected machine has, or the two to start with, each added and signed in where it
// stands (the app's own rows and panels, HarnessesStep.tsx). pill-router first once it is connected: it needs no
// sign-in of its own. The cap goes on Pill's capsule the moment something can run.

import { For, Show, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/solid/collapsible";
import { HARNESS_IDS } from "../data";
import { setProgress } from "../live";
import type { Setup } from "../live";
import { HarnessRow, RouterSection, useHarnessList } from "../HarnessesStep";
import type { RowItem } from "../HarnessesStep";
import { I, openOnboarding } from "../parts";
import { Pane } from "./parts";

const rank = (id: string): number => {
  const i = HARNESS_IDS.indexOf(id);
  return i < 0 ? HARNESS_IDS.length : i;
};

export function Connect(props: { s: Setup }): JSX.Element {
  const s = props.s;
  const { items, open, toggle, added } = useHarnessList(s);
  const [more, setMore] = createSignal(false, { ownedWrite: true });
  const ok = () => s.ready().length > 0;
  // One list in one order, whatever is added: a row never leaves from under the hand.
  const first = createMemo(() => [...items().mine, ...items().suggested].sort((a, b) => rank(a.id) - rank(b.id)));
  const Rows = (p: { of: RowItem[]; folded?: boolean }) => (
    <For each={p.of} keyed={(h) => h.id}>
      {(h) => <HarnessRow h={h()} s={s} open={open() === h().id} onToggle={() => toggle(h().id)} onAdded={(id) => added(id, !!p.folded)} />}
    </For>
  );
  return (
    <Pane
      h="Connect what you already use"
      lede="Claude, ChatGPT and Google plans work here. So do API keys."
      acts={
        <>
          <button type="button" class="onb-btn pri" aria-disabled={ok() ? undefined : "true"} aria-describedby={ok() ? undefined : "onb-why"} onClick={() => ok() && openOnboarding("devices")}>
            Continue
          </button>
          <Show when={!ok()}>
            <button
              type="button"
              class="onb-btn q"
              onClick={() => {
                setProgress((p) => ({ ...p, skipped: { ...p.skipped, harnesses: true } }));
                openOnboarding("devices");
              }}
            >
              Skip for now
            </button>
            <span class="onb-vh" id="onb-why">
              Add one to continue, or skip for now.
            </span>
          </Show>
        </>
      }
    >
      <Show when={s.pillRouter()}>
        <div class="ofl-list ofl-router">
          <RouterSection s={s} />
        </div>
      </Show>
      <div class="ofl-list">
        <Show when={first().length} fallback={<p class="onb-note">Looking for what this machine has</p>}>
          <Rows of={first()} />
        </Show>
      </div>
      <Collapsible class="ofl-list ofl-more" open={more()} onOpenChange={(o: boolean) => setMore(o)}>
        <CollapsibleTrigger class="onb-lk">
          More
          <I i={more() ? "i-down" : "i-chev"} s />
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <Rows of={items().rest} folded />
          <Show when={!s.pillRouter()}>
            <RouterSection s={s} />
          </Show>
        </CollapsiblePanel>
      </Collapsible>
    </Pane>
  );
}
