// What Pill may do on the Mac in front of the person: a row for each permission macOS will not ask for by itself at the
// moment it is needed. Allow asks macOS, or opens its page where asking shows nothing; the row then says what is left
// to do there, and ticks by itself. Nothing here holds the guide up: an agent works without any of them.

import { For, Show, createEffect, createMemo, createSignal, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { announce } from "../../shell/Announcer";
import { MAC_PERMISSIONS, macHow } from "../../kit/permission";
import type { Setup } from "../live";
import { I } from "../parts";
import { allowedOf } from "./mac";
import type { MacRow } from "./mac";
import { Pane } from "./parts";
import { t } from "../../i18n/t";
import "../../i18n/catalogs/en/onboarding";
import { noteAfter } from "../../i18n/join";

/** How long a row may say Checking before it is offered anyway. */
const CHECK_MS = 10_000;

export function Permissions(props: { s: Setup; /** On to the step after this one. */ onNext: () => void }): JSX.Element {
  const m = props.s.mac;
  const rows = m.rows;
  // The one row whose instructions are open.
  const [at, setAt] = createSignal("", { ownedWrite: true });
  // Why a press did not work, until the next one or until its row moves on.
  const [why, setWhy] = createSignal<{ id: string; text: string } | null>(null, { ownedWrite: true });
  const [late, setLate] = createSignal(false, { ownedWrite: true });
  onSettled(() => {
    const timer = setTimeout(() => setLate(true), CHECK_MS);
    return () => clearTimeout(timer);
  });
  m.watch(createMemo(() => m.answers() && rows().some((r) => r.state !== "on")));
  const some = () => allowedOf(rows()).on > 0;
  const nameOf = (r: MacRow) => MAC_PERMISSIONS[r.id].name;
  const whyOf = (r: MacRow) => (why()?.id === r.id ? why()!.text : "");
  /** Asked for already, and not on: what is left is in System Settings. */
  const again = (r: MacRow) => r.press !== "notify" && !whyOf(r) && (r.asked || !!r.hint || m.pressed().has(r.id));
  /** What is left to do in System Settings for it, as a press says it. */
  const left = (r: MacRow): string[] => macHow(r.id, m.macos(), m.app(), r.state === "refused" || r.state === "some" ? r.state : undefined);
  const how = (r: MacRow): string[] => (r.state === "refused" || (at() === r.id && r.state !== "on" && !r.hint && !whyOf(r)) ? left(r) : []);
  /** A row and what it now says, clear of the foot's button: in a short window that button lies over the last of them. */
  const show = (id: string) =>
    requestAnimationFrame(() => list?.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: "nearest", behavior: "instant" }));
  const press = (r: MacRow) => {
    if (!m.answers()) return;
    setWhy(null);
    setAt(r.id);
    show(r.id);
    announce(r.hint || left(r).join(" "));
    void m.press(r.id).then((text) => {
      if (!text || rows().find((x) => x.id === r.id)?.state === "on") return;
      setWhy({ id: r.id, text });
      show(r.id);
    });
  };

  // ── One comes on: said once, and a keyboard that was on its button goes on to the next ──
  let list: HTMLUListElement | undefined;
  let held = "";
  const onFocusIn = (e: FocusEvent) => (held = (e.target as Element).closest<HTMLElement>("[data-id]")?.dataset.id ?? "");
  // Kept where the button was taken away, and while the window is behind System Settings: neither is the person leaving.
  // Asked a moment later: a browser may say the focus went while the button it takes away is still on the page.
  const onFocusOut = (e: FocusEvent) => {
    const [from, to, was] = [e.target as Node, e.relatedTarget as Node | null, held];
    if (to) return void (!list?.contains(to) && (held = ""));
    queueMicrotask(() => from.isConnected && document.hasFocus() && held === was && document.activeElement !== from && (held = ""));
  };
  let was: ReadonlyMap<string, MacRow["state"]> | null = null;
  createEffect(rows, (now) => {
    const before = was;
    was = new Map(now.map((r) => [r.id, r.state]));
    if (!before) return;
    const came = now.filter((r) => r.state === "on" && before.has(r.id) && !["on", "checking"].includes(before.get(r.id)!));
    for (const r of now) if (why()?.id === r.id && before.get(r.id) !== r.state) setWhy(null);
    if (!came.length) return;
    announce(came.map((r) => t("onboarding.mac.isOn", { name: nameOf(r) })).reduce(noteAfter));
    const from = now.findIndex((r) => r.id === held);
    if (!came.some((r) => r.id === held)) return;
    held = "";
    requestAnimationFrame(() => {
      const a = document.activeElement;
      // Only where the focus was dropped: never taken from wherever the person has put it since.
      if (a && a !== document.body && !a.matches(".onb")) return;
      const next = [...now.slice(from + 1), ...now.slice(0, from)].find((r) => r.state === "off" && r.press);
      const to = next ? list?.querySelector<HTMLElement>(`[data-id="${next.id}"] button`) : document.querySelector<HTMLElement>(".ofl-acts .onb-btn");
      to?.focus({ preventScroll: true });
    });
  });

  const Press = (p: { r: MacRow; label: string; name: string }) => (
    <button type="button" class="onb-btn sm" aria-label={p.name} aria-disabled={m.answers() ? undefined : "true"} onClick={() => press(p.r)}>
      {p.label}
    </button>
  );
  return (
    <Pane
      h={t("onboarding.mac.title")}
      lede={t("onboarding.mac.lede")}
      acts={
        <button type="button" class={{ "onb-btn": true, pri: some() }} onClick={() => props.onNext()}>
          {some() ? t("common.continue") : t("onboarding.skip")}
        </button>
      }
    >
      <ul class="ofl-list ofl-perms" aria-label={t("onboarding.mac.what")} ref={(el: HTMLUListElement) => (list = el)} onFocusIn={onFocusIn} onFocusOut={onFocusOut}>
        <For each={rows()} keyed={(r) => r.id}>
          {(r) => (
            <li class="onb-hr" data-id={r().id} data-state={r().state}>
              <I i={MAC_PERMISSIONS[r().id].icon} />
              <span>
                <span class="nm">{nameOf(r())}</span>
                <Show when={whyOf(r())} fallback={<span class="st2">{r().hint || MAC_PERMISSIONS[r().id].line}</span>}>
                  <span class="st2 onb-fault" role="alert">
                    {whyOf(r())}
                  </span>
                </Show>
              </span>
              <Show when={r().state === "on"}>
                <span class="ok">
                  <I i="i-check" s />
                  {t("onboarding.mac.on")}
                </span>
              </Show>
              <Show when={r().state === "some"}>
                <span class="ofl-end">
                  <span>{t("onboarding.mac.some")}</span>
                  <Press r={r()} label={t("common.change")} name={t("onboarding.mac.changeOne", { name: nameOf(r()) })} />
                </span>
              </Show>
              <Show when={r().state === "checking" && !late()}>
                <span class="ofl-end">
                  <span>{t("onboarding.mac.checking")}</span>
                </span>
              </Show>
              <Show when={(r().state === "off" || (r().state === "checking" && late())) && r().press}>
                <Show when={again(r())} fallback={<Press r={r()} label={t("common.allow")} name={t("onboarding.mac.allowOne", { name: nameOf(r()) })} />}>
                  <Press r={r()} label={t("onboarding.mac.openAgain")} name={t("onboarding.mac.openAgainOne", { name: nameOf(r()) })} />
                </Show>
              </Show>
              <Show when={how(r()).length === 1}>
                <p class="ofl-how">{how(r())[0]}</p>
              </Show>
              <Show when={how(r()).length > 1}>
                <ol class="ofl-how">
                  <For each={how(r())}>{(step) => <li>{step}</li>}</For>
                </ol>
              </Show>
            </li>
          )}
        </For>
      </ul>
      <p class="ofl-wait" role="status">
        {m.answers() ? "" : t("onboarding.mac.waiting")}
      </p>
    </Pane>
  );
}
