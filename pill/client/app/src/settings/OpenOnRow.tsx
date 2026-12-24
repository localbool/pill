// Settings, General, This device: Open on. The row ends in a pill naming where this device opens (its mark and its
// name); pressed, a menu beside it on the desktop (a sheet from the foot on the phone) offers Home (the default), New
// thread, Inbox, the assistant's In-app chat when In-app is on, and every open project under Projects. Kept on this
// device only (`openOn.ts`). `useOpenOnBoot`: the app's cold start on no address of its own opens there.

import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Menu as UiMenu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/solid/menu";
import { useModel } from "../model";
import { go, place } from "../route";
import { phone } from "../kit/frame";
import { useRows, useRowsLoaded } from "../sync";
import { ASSISTANT_NAME, Ic, ProjectIcon, str } from "../ui";
import { inAppOn } from "../chat/inApp";
import { usingStandIn } from "../chat/inAppData";
import { LRow } from "./DetailParts";
import { COLD_HASH, bareAddress, keepOpenOn, openOnOfValue, openOnValue, readOpenOn, resolveOpenOn, waitsForRows } from "./openOn";
import type { OpenOn } from "./openOn";

interface Choice {
  value: string;
  label: string;
  icon?: string;
  project?: { name: string; icon?: unknown };
  meta?: string;
}

export function OpenOnRow(): JSX.Element {
  const m = useModel();
  const [pref, setPref] = createSignal<OpenOn>(readOpenOn(), { ownedWrite: true });
  const [open, setOpen] = createSignal(false, { ownedWrite: true });
  // Whether In-app is on is read only once it is needed (the menu open, or the In-app chat chosen): the channels are
  // never asked for just to draw General, so its own rows come in as fast as before. A memo over a list asked for or
  // not, never a signal written from a component of its own (P1-3).
  const wantsInApp = () => open() || pref().kind === "in_app";
  const channels = useRows("channel", () => (wantsInApp() ? { kind: "channel" } : null));
  const inApp = createMemo(() => usingStandIn() || channels().some((c) => inAppOn(c)));
  const assistant = () => str(m.workspace()?.assistant_name) || ASSISTANT_NAME;
  const projects = createMemo(() => m.projects().filter((p) => str(p.state) !== "archived" && str(p.id)));
  const fixed = createMemo<Choice[]>(() => [
    { value: "home", label: "Home", icon: "i-home", meta: "Default" },
    { value: "new", label: "New thread", icon: "i-compose" },
    { value: "inbox", label: "Inbox", icon: "i-ask" },
    ...(inApp() ? [{ value: "in_app", label: assistant(), icon: "i-bubble" }] : []),
  ]);
  const listed = createMemo<Choice[]>(() => projects().map((p) => ({ value: `project:${str(p.id)}`, label: str(p.name) || "Project", project: { name: str(p.name) || "Project", icon: p.icon } })));
  // What the pill names: the choice, or Home where it names something gone (as the start would open).
  const shown = createMemo<Choice>(() => {
    const v = openOnValue(pref());
    return [...fixed(), ...listed()].find((c) => c.value === v) ?? fixed()[0]!;
  });
  const choose = (value: string) => {
    const next = openOnOfValue(value);
    keepOpenOn(next);
    setPref(next);
    setOpen(false);
  };
  const lead = (c: Choice) => (
    <Show when={c.project} fallback={<Ic i={c.icon ?? "i-home"} class="ic s" />}>
      {(p) => <ProjectIcon name={p().name} icon={p().icon} class="oo-pic" />}
    </Show>
  );
  const item = (c: Choice) => (
    <MenuItem class="u-menu-i oo-i" value={c.value}>
      <span class="oo-lead">{lead(c)}</span>
      <span class="u-menu-l">
        {c.label}
        <Show when={openOnValue(pref()) === c.value}>
          <span class="u-sr">, chosen</span>
        </Show>
      </span>
      <Show when={c.meta}>
        <span class="u-menu-h">{c.meta}</span>
      </Show>
      <Show when={openOnValue(pref()) === c.value}>
        <Ic i="i-check" class="u-ic u-menu-c" />
      </Show>
    </MenuItem>
  );
  return (
    <>
      <LRow
        name="Open on"
        class="oo-row"
        end={
          <UiMenu open={open()} onOpenChange={(o: boolean) => setOpen(o)} onAction={(v: string) => choose(v)} presentation={phone() ? "sheet" : "popover"}>
            <MenuTrigger class={open() ? "oo-pill open" : "oo-pill"} aria-label={`Open on: ${shown().label}`}>
              <span class="oo-lead">{lead(shown())}</span>
              <span class="oo-pn">{shown().label}</span>
              <Ic i="i-down" class="ic s oo-chev" />
            </MenuTrigger>
            <MenuContent class={phone() ? "u-menu u-menu-sheet u-on-float oo-menu" : "u-menu u-on-float oo-menu"} side="bottom" align="end" sideOffset={4} collisionPadding={8}>
              <Show when={phone()}>
                <div class="oo-title" aria-hidden="true">
                  Open on
                </div>
              </Show>
              <For each={fixed()}>{(c) => item(c)}</For>
              <Show when={listed().length}>
                <MenuSeparator class="u-menu-r" />
                <div class="oo-lbl" aria-hidden="true">
                  Projects
                </div>
                <For each={listed()}>{(c) => item(c)}</For>
              </Show>
            </MenuContent>
          </UiMenu>
        }
      />
    </>
  );
}


/**
 * Once, as the app first starts: when it was opened on no address of its own (``, `#`, `#/`) and nothing has moved it
 * since, it opens where this device's Open on says. A project or the In-app chat waits for the device's rows (never
 * more than `GIVE_UP_MS`), and anything already opened by then (a link, a press) wins.
 */
const GIVE_UP_MS = 8000;
/** The start this page load opened on was decided: never again, whatever is drawn again (M13). */
let booted = false;
export function useOpenOnBoot(): void {
  const pref = readOpenOn();
  if (booted || pref.kind === "home" || !bareAddress(COLD_HASH)) return void (booted = true);
  const started = Date.now();
  // Only a project or the In-app chat waits on rows; any other start asks for none.
  const waits = waitsForRows(pref);
  const projects = useRowsLoaded("project", () => (waits && pref.kind === "project" ? { kind: "project" } : null));
  const channels = useRowsLoaded("channel", () => (waits && pref.kind === "in_app" ? { kind: "channel" } : null));
  createEffect(
    () => ({
      ready: usingStandIn() || !waits || (pref.kind === "project" ? projects.loaded() : channels.loaded()),
      projects: projects.rows(),
      channels: channels.rows(),
    }),
    (s) => {
      if (booted) return;
      const here = place();
      // Moved already (a link, a notification, a press): that wins.
      if (!bareAddress(location.hash) || here.project || here.screen.kind !== "none" || Date.now() - started > GIVE_UP_MS) {
        booted = true;
        return;
      }
      if (!s.ready) return;
      booted = true;
      const to = resolveOpenOn(pref, {
        projects: s.projects.map((p) => ({ id: str(p.id), archived: str(p.state) === "archived" })),
        hasInApp: usingStandIn() || s.channels.some((c) => inAppOn(c)),
      });
      if (to.project || to.screen.kind !== "none") go(to, { replace: true });
    },
  );
}
