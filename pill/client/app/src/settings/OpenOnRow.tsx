// Settings, General, This device: Open on. The row ends in a pill naming where this device opens (its mark and its
// name); pressed, a menu beside it on the desktop (a sheet from the foot on the phone) offers Home (the default), New
// thread, Inbox, the assistant's In-app chat when In-app is on, and every open project under Projects. Kept on this
// device only (`openOn.ts`). The app's cold start opens there (`openOnBoot.ts`).

import { For, Show, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Menu as UiMenu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/solid/menu";
import { useModel } from "../model";
import { phone } from "../kit/frame";
import { useRows } from "../sync";
import { ASSISTANT_NAME, Ic, ProjectIcon, str } from "../ui";
import { inAppOn } from "../chat/inApp";
import { usingStandIn } from "../chat/inAppData";
import { LRow } from "./DetailParts";
import { keepOpenOn, openOnOfValue, openOnValue, readOpenOn } from "./openOn";
import type { OpenOn } from "./openOn";
import "../i18n/catalogs/en/settings";
import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";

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
    { value: "home", label: t("settingsInline.vaultAccess.home"), icon: "i-home", meta: t("settings.sandboxes.default3") },
    { value: "new", label: t("settings.openOnRow.newThread"), icon: "i-compose" },
    { value: "inbox", label: t("settings.openOnRow.inbox"), icon: "i-ask" },
    ...(inApp() ? [{ value: "in_app", label: assistant(), icon: "i-bubble" }] : []),
  ]);
  const listed = createMemo<Choice[]>(() => projects().map((p) => ({ value: `project:${str(p.id)}`, label: str(p.name) || t("settings.sandboxes.project2"), project: { name: str(p.name) || t("settings.sandboxes.project2"), icon: p.icon } })));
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
          <span class="u-sr">{t("settings.openOnRow.chosen")}</span>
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
        find="Open on" name={t("settings.openOnRow.open")}
        class="oo-row"
        end={
          <UiMenu open={open()} onOpenChange={(o: boolean) => setOpen(o)} onAction={(v: string) => choose(v)} presentation={phone() ? "sheet" : "popover"}>
            <MenuTrigger class={open() ? "oo-pill open" : "oo-pill"} aria-label={t("settings.openOnRow.open2", { label: shown().label })}>
              <span class="oo-lead">{lead(shown())}</span>
              <span class="oo-pn">{shown().label}</span>
              <Ic i="i-down" class="ic s oo-chev" />
            </MenuTrigger>
            <MenuContent class={phone() ? "u-menu u-menu-sheet u-on-float oo-menu" : "u-menu u-on-float oo-menu"} side="bottom" align="end" sideOffset={4} collisionPadding={8}>
              <Show when={phone()}>
                <div class="oo-title" aria-hidden="true">
                  {t("settings.openOnRow.open")}
                </div>
              </Show>
              <For each={fixed()}>{(c) => item(c)}</For>
              <Show when={listed().length}>
                <MenuSeparator class="u-menu-r" />
                <div class="oo-lbl" aria-hidden="true">
                  {t("settingsInline.settings.projects")}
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
