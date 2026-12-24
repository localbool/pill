// Adding a phone: pill.link turned on (`workspace.set_connection`), then the app's own pairing code (`PairBox`), its
// fifteen minutes, and Approve or Deny for a device that opened it. The other ways are folded under it. Once one is in,
// a second capsule with the same name on it stands beside the first.

import { For, Show, createEffect, createMemo, createSignal, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/solid/collapsible";
import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/solid/segmented-control";
import { useAct } from "../../settings/Form";
import { hubWords } from "../../settings/AttachPlugin";
import { PairBox, TailscaleSetup } from "../../settings/Devices";
import type { Via } from "../../settings/Devices";
import { str } from "../../ui";
import { WAYS } from "../data";
import { setProgress } from "../live";
import type { Setup } from "../live";
import { DeviceIcon, PairRequests, RelayRow, useVia } from "../DevicesStep";
import { PAIR_MOVE } from "../state";
import { I, openOnboarding } from "../parts";
import { Pane } from "./parts";

/** A press this soon after the button came to say something else was meant for what it said before. */
const SAME_PRESS_MS = 600;

export function Phone(props: { s: Setup }): JSX.Element {
  const s = props.s;
  const w = useVia(s);
  const [ways, setWays] = createSignal(false, { ownedWrite: true });
  const paired = () => s.others().length > 0;
  const turnOn = useAct("Not turned on", (r) => hubWords(r, "Not turned on"));
  const shown = createMemo((): Via | null => (w.canPair() ? w.via() : null));
  // One that comes in while its code is on screen is said where the code was (`PairBox`), so not again under it.
  const before = new Set(untrack(s.others).map((d) => str(d.id)));
  const relaySaid = () => keyless() || (w.via() === "relay" && s.conn().relayOn && s.relay().tone !== "ok");
  const keyless = () => !s.conn().relayKeyed && !s.conn().relayOn;
  const moveOff = () => turnOn.busy() || (w.move() === "relay-on" && !s.conn().relayKeyed);
  const doMove = () => {
    if (moveOff()) return;
    const m = w.move();
    if (m === "relay-on") void turnOn.act("workspace.set_connection", { relay: true });
    else if (m === "tailscale-on") void turnOn.act("workspace.set_connection", { tailscale: true });
    else w.pick(m === "use-relay" ? "relay" : "local");
  };
  const on = () => {
    if (!paired()) setProgress((p) => ({ ...p, skipped: { ...p.skipped, devices: true } }));
    openOnboarding("ready");
  };
  // One button for the whole step, whatever it says: the hand and the keyboard stay on it as it changes.
  const waits = createMemo(() => !paired() && !w.canPair());
  let turned = -Infinity;
  createEffect(waits, (now, was) => {
    if (was && !now) turned = performance.now();
  });
  const press = () => {
    if (waits()) return doMove();
    if (performance.now() - turned >= SAME_PRESS_MS) on();
  };
  return (
    <Pane
      h="Add your phone"
      lede="Reach it from anywhere, end-to-end encrypted."
      acts={
        <>
          <button
            type="button"
            class={{ "onb-btn": true, pri: waits() || paired() }}
            aria-disabled={waits() && moveOff() ? "true" : undefined}
            aria-describedby={waits() && w.move() === "relay-on" && keyless() ? "onb-relay-k" : undefined}
            onClick={press}
          >
            {waits() ? (turnOn.busy() ? "Turning on" : PAIR_MOVE[w.move()]) : paired() ? "Continue" : "Skip for now"}
          </button>
          <Show when={waits()}>
            <button type="button" class="onb-btn q" onClick={on}>
              Skip for now
            </button>
          </Show>
          <Show when={turnOn.why()}>
            <p class="onb-why onb-fault" role="alert">
              {turnOn.why()}
            </p>
          </Show>
        </>
      }
    >
      <Show when={shown()} keyed>
        {(v) => (
          <div class="plc onb-pairw onb-real ofl-pair">
            <PairBox via={v} />
          </div>
        )}
      </Show>
      <Show when={!shown()}>
        <Show when={w.via() === "tailscale"}>
          <div class="plc onb-pairw onb-real ofl-pair">
            <Show when={s.conn().tsOn && s.conn().tsSetup} fallback={<p class="onb-note">{s.conn().tsFound ? "Turn on Tailscale to pair through it." : "Tailscale isn't on the hub's computer."}</p>}>
              <TailscaleSetup line={s.conn().tsSetup} />
            </Show>
          </div>
        </Show>
        <Show when={w.via() === "custom"}>
          <p class="onb-note">No address of your own is set for Pill. Add one in Settings, Places.</p>
        </Show>
        <PairRequests s={s} />
      </Show>
      {/* On its way, or stopped: said here. Working, it is one of the other ways' own rows. */}
      <Show when={relaySaid()}>
        <RelayRow s={s} />
      </Show>
      <Show when={paired()}>
        <div class="ofl-list ofl-devs">
          <For each={s.others()}>
            {(d: Row) => (
              <div class="onb-dev" data-device={str(d.id)} data-new={before.has(str(d.id)) ? undefined : ""}>
                <DeviceIcon os={str(d.os)} />
                <span>{str(d.name) || "A device"}</span>
                <small>{str(d.os)}</small>
              </div>
            )}
          </For>
        </div>
      </Show>
      <Collapsible class="ofl-list ofl-more" open={ways()} onOpenChange={(o: boolean) => setWays(o)}>
        <CollapsibleTrigger class="onb-lk">
          Other ways
          <I i={ways() ? "i-down" : "i-chev"} s />
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <Show when={s.conn().relayOn && !relaySaid()}>
            <RelayRow s={s} />
          </Show>
          <SegmentedControl class="onb-opts two" orientation="vertical" aria-label="How devices reach Pill" value={w.via()} onValueChange={(v: string | null) => v && w.pick(v as Via)}>
            <For each={WAYS}>
              {(x) => (
                <SegmentedControlItem value={x[0]}>
                  <I i="i-check" s />
                  <span>{x[1]}</span>
                  <small>{x[2]}</small>
                </SegmentedControlItem>
              )}
            </For>
          </SegmentedControl>
        </CollapsiblePanel>
      </Collapsible>
    </Pane>
  );
}
