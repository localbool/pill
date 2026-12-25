// The rebuilt setup guide: its screens over one take (take.ts), one more of them on the Mac Pill runs on
// (Permissions.tsx). Its addresses, when it opens by itself, how it closes, and everything it reads and sends are the
// guide's as before (state.ts, host.ts, live.ts); this is how it is drawn.

import { For, Match, Show, Switch, createEffect, createMemo, createSignal, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { place } from "../../route";
import { announce } from "../../shell/Announcer";
import { mode, setTheme } from "../../theme";
import { LOCKUP } from "../../ui";
import { hapticNotify } from "../../platform/haptics";
import { status } from "../../sync";
import { SetupContext } from "../context";
import type { OnboardingStep } from "../data";
import { closeOnboarding } from "../host";
import { forgetResume, progress, useSetup } from "../live";
import { resumeStep } from "../state";
import { draft } from "../name";
import { useVia } from "../DevicesStep";
import { Go, I, openOnboarding } from "../parts";
import { Backdrop } from "./Backdrop";
import { Agent, agentRows } from "./Agent";
import { Connect } from "./Connect";
import { Meet } from "./Meet";
import { allowedOf, latched } from "./mac";
import { Name } from "./Name";
import { Permissions } from "./Permissions";
import { Phone } from "./Phone";
import { Ready } from "./Ready";
import { sampled } from "./sample";
import { Take } from "./take";
import type { Act } from "./take";

const MARK = LOCKUP.replace(/(id="|url\(#)(lk[dl][bc])/g, "$1ofl-$2");
/** Wide enough for the words to stand beside the capsule; flow.css has the same width. */
const WIDE = matchMedia("(min-width: 1000px)");
const [wide, setWide] = createSignal(WIDE.matches, { ownedWrite: true });
WIDE.addEventListener("change", (e) => setWide(e.matches));

const ACT: Readonly<Record<OnboardingStep, Act>> = { welcome: "meet", how: "meet", assistant: "name", harnesses: "power", permissions: "mac", devices: "phone", agent: "agent", ready: "ready" };
/** The things setup does, in order: what the bar lists. The third only where it is in the guide (mac.ts). */
const STEPS = [
  { id: "assistant", label: "Name", h: "Name your assistant" },
  { id: "harnesses", label: "Connect", h: "Connect what you already use" },
  { id: "permissions", label: "Permissions", h: "Let Pill use this Mac" },
  { id: "devices", label: "Phone", h: "Add your phone" },
] as const;
/** How long the Permissions step's address waits to know whether it is in the guide, once the hub has said what it
 *  offers; and where it may take longer: a hub that says nothing yet, or a Mac starting again after macOS quit Pill,
 *  whose first look at its permissions may take 8 seconds (the node's `CHILD_WAIT`). */
const TELL_MS = 2_000;
const LONG_MS = 10_000;

export function Flow(): JSX.Element {
  const s = sampled(useSetup());
  const via = useVia(s);
  const step = (): OnboardingStep => {
    const sc = place().screen;
    return sc.kind === "onboarding" ? (sc.step === "how" ? "welcome" : sc.step) : "welcome";
  };
  // Whether the Permissions step is in this visit's guide: kept as first told (mac.ts `latched`).
  const [mac, setMac] = createSignal<boolean | undefined>(undefined, { ownedWrite: true });
  let stood = untrack(step);
  createEffect(
    () => ({ now: s.mac.listed(), at: step() }),
    ({ now, at }) => {
      const past = stood === "harnesses" && (at === "devices" || at === "ready");
      stood = at;
      setMac((was) => latched(was, now, past));
    },
  );
  const resumed = resumeStep(untrack(progress), Date.now()) !== null;
  const steps = createMemo(() => STEPS.filter((x) => x.id !== "permissions" || mac() === true));
  // Its address where it does not belong, or is not known to in time: on to the next.
  createEffect(
    () => (step() !== "permissions" || mac() === true ? null : mac() === false ? 0 : status()?.features && !resumed ? TELL_MS : LONG_MS),
    (wait) => {
      if (wait === null) return;
      if (!wait) return void openOnboarding("devices", undefined, { replace: true });
      const t = setTimeout(() => setMac((was) => was ?? false), wait);
      return () => clearTimeout(t);
    },
  );
  // Left: opening Pill again does not come back to it.
  createEffect(step, (st) => {
    if (st !== "permissions") forgetResume();
  });
  /** The screen drawn: none while that step's address waits. */
  const shown = createMemo(() => (step() === "permissions" && mac() !== true ? null : step()));
  const act = createMemo(() => ACT[step()]);
  const take = new Take();
  const fresh = !untrack(progress).tourDone;
  take.act = untrack(act);
  take.pill.onShut = () => hapticNotify("success");
  // A name picked comes round on it; one typed is there as it is typed.
  let turn = false;
  const facts = createMemo(() => ({
    name: (draft() ?? s.name()).trim(),
    ready: s.ready().length > 0,
    paired: s.others().length > 0,
    inviting: via.canPair(),
    agent: agentRows(s).filter((r) => r.done).length / 4,
    allowed: mac() === true ? allowedOf(s.mac.rows()).on : -1,
  }));
  createEffect(facts, (f) => {
    take.know(f, turn);
    turn = false;
  });
  createEffect(act, (a) => take.go(a));

  const [frame, setFrame] = createSignal<HTMLDivElement | undefined>(undefined, { ownedWrite: true });
  const [room, setRoom] = createSignal<HTMLElement | undefined>(undefined, { ownedWrite: true });
  // Each move: the screen at its top, and the keyboard on its heading, the guide's one h1.
  let moves = 0;
  createEffect(shown, (st) => {
    if (!st) return;
    if (moves++ > 0 && !wide()) announce(at() < 0 ? "" : `${steps()[at()]!.label}, step ${at() + 1} of ${steps().length}`);
    let over = false;
    const toHeading = () => {
      const h = frame()?.querySelector<HTMLElement>("#onb-h");
      if (h && document.activeElement !== h) h.focus({ preventScroll: true });
    };
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        // on to another screen meanwhile: that one's heading, never this one's
        if (over) return;
        frame()?.scrollTo({ top: 0 });
        frame()?.querySelector(".ofl-pane")?.scrollTo({ top: 0 });
        toHeading();
        requestAnimationFrame(() => {
          if (over) return;
          const a = document.activeElement;
          if (!a || a === document.body || !frame()?.closest(".onb")?.contains(a)) toHeading();
        });
      }),
    );
    document.title = `${st === "welcome" ? "Welcome to Pill" : st === "agent" ? "Hand it to your agent" : st === "ready" ? "Ready" : STEPS.find((x) => x.id === st)!.h} - Set up Pill`;
    return () => {
      over = true;
      document.title = "pill.dev";
    };
  });
  const at = () => steps().findIndex((x) => x.id === step());
  const back = () => {
    const i = step() === "ready" ? steps().length : at();
    openOnboarding(i > 0 ? steps()[i - 1]!.id : "welcome");
  };
  const done = (id: (typeof STEPS)[number]["id"]) => (id === "permissions" ? allowedOf(s.mac.rows()).on > 0 : s.done()[id]);
  return (
    <SetupContext value={s}>
      <div ref={(el: HTMLDivElement) => setFrame(el)} class="ofl-main" data-step={step()}>
        <Backdrop take={take} page={frame} room={room} wide={wide} />
        <Switch>
          <Match when={step() === "welcome"}>
            <Meet take={take} first={fresh} />
          </Match>
          <Match when={step() === "assistant"}>
            <Name s={s} onTurn={() => (turn = true)} />
          </Match>
          <Match when={step() === "harnesses"}>
            <Connect s={s} onNext={() => openOnboarding(mac() === true ? "permissions" : "devices")} />
          </Match>
          <Match when={shown() === "permissions"}>
            <Permissions s={s} />
          </Match>
          <Match when={step() === "devices"}>
            <Phone s={s} />
          </Match>
          <Match when={step() === "agent"}>
            <Agent s={s} />
          </Match>
          <Match when={step() === "ready"}>
            <Ready s={s} take={take} mac={mac() === true} />
          </Match>
        </Switch>
        <div class="ofl-room" ref={(el: HTMLDivElement) => setRoom(el)} aria-hidden="true" />
      </div>
      <header class="ofl-bar">
        <Show
          when={step() === "welcome" || wide()}
          fallback={
            <button type="button" class="ofl-ib" aria-label="Back" onClick={back}>
              <I i="i-back" />
            </button>
          }
        >
          <button type="button" class="onb-logo" aria-label="Pill setup, back to the start" onClick={() => openOnboarding("welcome")}>
            <span class="wmk" innerHTML={MARK} />
          </button>
        </Show>
        <Show when={step() !== "welcome"}>
          <nav class="ofl-steps" aria-label="Setup steps" data-n={steps().length}>
            <For each={steps()}>
              {(x) => (
                <Go step={x.id} class="ofl-st" current={step() === x.id}>
                  <Show when={done(x.id)}>
                    <I i="i-check" s />
                  </Show>
                  <span>{x.label}</span>
                  {/* four do not fit a narrow window: the one it is on, and how far that is (flow.css) */}
                  <Show when={steps().length > 3 && step() === x.id}>
                    <span class="ofl-n" dir="auto">{`${at() + 1} of ${steps().length}`}</span>
                  </Show>
                  <Show when={done(x.id)}>
                    <span class="onb-vh">, done</span>
                  </Show>
                </Go>
              )}
            </For>
          </nav>
        </Show>
        <span class="ofl-sp" />
        <Show when={step() === "welcome" || wide()}>
          <button type="button" class="ofl-ib" aria-label={mode() === "paper" ? "Switch to dark theme" : "Switch to light theme"} onClick={() => setTheme(mode() === "paper" ? "dark" : "light")}>
            <I i={mode() === "paper" ? "i-moon" : "i-sun"} />
          </button>
        </Show>
        <Show when={step() !== "ready"}>
          <button type="button" class="ofl-later onb-later" onClick={() => void closeOnboarding()}>
            Later
          </button>
        </Show>
      </header>
    </SetupContext>
  );
}
