// Which Inbox is on screen, switched in place beside its title: a pill names it (All, Home, or the project with its icon)
// and opens the list, drawn as the new thread's place picker draws its own (`shell/NewTargetPicker.tsx`, the `.ntp`
// grammar). Desktop and tablet: a popover under the pill with a search field, walked with the arrow keys; Cmd+J
// (Ctrl+J) opens and closes it. Phone: a sheet from the foot, the same search and list. The list (`inboxScope.ts`):
// All, then Home, then the projects with asks waiting (most first, each with its count), then the others in their own
// order. A pick replaces the Inbox's address, so Back never walks through every scope tried.

import { For, Show, createEffect, createMemo, createSignal, onCleanup, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { Popover, PopoverContent, PopoverTrigger } from "@ui-sdk/solid/popover";
import { isImeComposing } from "../kit/ime";
import { go, phone } from "../route";
import { useModel } from "../model";
import { Ic, ProjectIcon } from "../ui";
import { Kbd } from "../kit/Button";
import { Sheet } from "../kit/Sheet";
import { hapticTick } from "../platform/haptics";
import { inboxCounts } from "../shell/inbox";
import { pillFocus } from "../shell/pickerFocus";
import { mayAutoFocusPointer } from "../thread/Composer";
import { integrationRows } from "../settings/integrations/api";
import { asksSaid, inboxPlace, inboxScope, isHomeScope, scopeHere } from "./inboxScope";
import type { ScopeOption } from "./inboxScope";
import "./inbox-scope.css";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";

/** The shortcut's modifier as this device writes it. */
const modKey = () => (typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent) ? "\u2318" : "Ctrl");

/** The list's search, and the frame it is drawn in: the popover, the phone's sheet. */
const FIELD = ".isp .ntp-s input";
const FRAME = ".isp.ntp-pop, .isp-sheet";

/** A dialog or sheet over the screen, seen: the shortcut is its, never the Inbox's behind it. */
const modalUp = () => [...document.querySelectorAll<HTMLElement>('[aria-modal="true"], dialog[open]')].some((d) => d.getClientRects().length > 0);

/** A scope's mark, All's too: one tile, so every name starts on the same line (`.ntp-lead`, design/in-app.css). */
function Lead(props: { o: ScopeOption }): JSX.Element {
  return (
    <span class="ntp-lead isp-lead" aria-hidden="true">
      <Show when={props.o.id && !isHomeScope(props.o.id)} fallback={<Ic i={props.o.id ? "i-home" : "i-layers"} class="ic s" />}>
        <ProjectIcon name={props.o.name} icon={props.o.icon} class="ntp-pic" />
      </Show>
    </span>
  );
}

/** After a pick the new Inbox's pill takes the focus, whatever picked it. */
const toPill = pillFocus(".main.akn .isp-pill", ".isp, .u-sheet");

/** `project`: the Inbox on screen (`null`: All; `HOME_SCOPE`: Home). `away`: its list is out of sight, so Cmd+J is not its. */
export function InboxScopePicker(props: { project: string | null; away?: boolean }): JSX.Element {
  const m = useModel();
  const integrations = integrationRows();
  const counts = createMemo(() => inboxCounts(m.asks(), m.askThreads(), m.projectOf, integrations.requests() as unknown as Row[]));
  const [open, setOpen] = createSignal(false, { ownedWrite: true });
  // Whether the shortcut opened it: a keyboard is at hand then, whatever the screen's pointer. Until it closes.
  const [byKey, setByKey] = createSignal(false, { ownedWrite: true });
  const [query, setQuery] = createSignal("", { ownedWrite: true });
  const [at, setAt] = createSignal(0, { ownedWrite: true });
  const here = createMemo(() => scopeHere(m.projects(), counts(), props.project));
  const scope = createMemo(() => inboxScope(m.projects(), counts(), query()));
  const options = () => scope().options;
  /** An option brought into sight, no further than it takes; the first with its group's name over it. */
  const reveal = (i: number) => {
    if (i === 0) document.querySelector<HTMLElement>(".isp .ntp-l")?.scrollTo({ top: 0 });
    else document.querySelector<HTMLElement>(`.isp .ntp-l [data-i="${i}"]`)?.scrollIntoView({ block: "nearest" });
  };
  /**
   * Whether the search takes the focus as the list opens: opened by the shortcut, or under a mouse. Under a finger the
   * list's own frame has it (`"content"`), so no keyboard slides up over the projects; a tap on the search still does.
   */
  const toField = () => byKey() || (!phone() && mayAutoFocusPointer());
  // The scope in force under the keyboard, and in sight, each time the list opens, whatever was searched for before.
  createEffect(open, (o) => {
    if (!o) return void setByKey(false);
    const field = toField();
    setQuery("");
    const i = Math.max(0, inboxScope(m.projects(), counts(), "").options.findIndex((p) => p.id === props.project));
    setAt(i);
    requestAnimationFrame(() => {
      if (field) document.querySelector<HTMLInputElement>(FIELD)?.focus();
      reveal(i);
    });
  });
  // Open as its list goes out of sight: closed, never left standing with nothing under it.
  createEffect(
    () => !!props.away,
    (away) => {
      if (away) setOpen(false);
    },
  );
  // A search starts again at the top, and in sight there however far down the list was: set as it is typed, never by an
  // effect on the words, which would also run as opening clears them and move the highlight off the scope in force.
  const search = (words: string) => {
    setQuery(words);
    setAt(0);
    requestAnimationFrame(() => reveal(0));
  };
  const pick = (o: ScopeOption | undefined) => {
    if (!o) return;
    setOpen(false);
    if (o.id === props.project) return;
    if (phone()) hapticTick();
    toPill.picked();
    go(inboxPlace(o.id), { replace: true });
  };
  // The arrows alone scroll the list: a mouse passing over a row half in sight never moves it from under the pointer.
  const step = (by: 1 | -1) => {
    const n = options().length;
    setAt((i) => (n ? (i + by + n) % n : 0));
    requestAnimationFrame(() => reveal(at()));
  };
  const onKey = (e: KeyboardEvent) => {
    if (isImeComposing(e)) return;
    if (e.key === "ArrowDown") (e.preventDefault(), step(1));
    else if (e.key === "ArrowUp") (e.preventDefault(), step(-1));
    else if (e.key === "Enter") (e.preventDefault(), pick(options()[at()]));
    else if (e.key === "Escape") (e.preventDefault(), setOpen(false));
  };
  // The same keys with the focus on the list's own frame, as a finger's opening leaves it. The frame's alone: the
  // search's keys are its own (above), and Close keeps Enter.
  const frameKey = (e: KeyboardEvent) => {
    if (open() && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.altKey && (e.target as Element | null)?.matches?.(FRAME)) onKey(e);
  };
  // Cmd+J (Ctrl+J) while the Inbox is on screen: never from a field being typed in elsewhere, nor under another
  // dialog; from the list itself (its search, its frame) it closes the list again.
  const shortcut = (e: KeyboardEvent) => {
    // By the key's place, so a keyboard of another language opens it too.
    if (props.away || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.code !== "KeyJ" || e.defaultPrevented) return;
    const t = e.target as HTMLElement | null;
    if (!t?.closest?.(".isp, .isp-sheet")) {
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      if (modalUp()) return;
    }
    e.preventDefault();
    setByKey(!open());
    setOpen((o) => !o);
  };
  document.addEventListener("keydown", shortcut);
  document.addEventListener("keydown", frameKey);
  onCleanup(() => {
    document.removeEventListener("keydown", shortcut);
    document.removeEventListener("keydown", frameKey);
  });
  onSettled(() => {
    if (toPill.arrived()) toPill.focus();
  });

  const optionOf = (o: ScopeOption, i: number, counted: boolean) => (
    <button
      type="button"
      id={`isp-o-${i}`}
      data-i={i}
      data-scope={o.id ?? ""}
      role="option"
      tabindex={-1}
      aria-selected={at() === i ? "true" : "false"}
      class={{ "ntp-o": true, on: at() === i, cur: o.id === props.project }}
      onPointerMove={() => setAt(i)}
      onClick={() => pick(o)}
    >
      <Lead o={o} />
      <span class="ntp-n" dir="auto">
        {o.name}
      </span>
      {/* The tick before the count, never after it: the counts keep one column down the list's end. */}
      <Show when={o.id === props.project}>
        <Ic i="i-check" class="ic s ntp-c" />
      </Show>
      <Show when={counted && o.asks > 0}>
        <span class="isp-cnt num" aria-hidden="true">
          {o.asks}
        </span>
        <span class="sr">{asksSaid(o.asks)}</span>
      </Show>
      <Show when={o.id === props.project}>
        <span class="sr">{t("asks.scope.current")}</span>
      </Show>
    </button>
  );
  const withAsks = () => scope().withAsks;
  const withoutAsks = () => scope().withoutAsks;
  /** All and Home, over the projects' groups and in neither. */
  const top = () => [scope().all, scope().home].filter((o) => o !== null);
  const lead = () => top().length;
  const list = () => (
    <>
      <div class="ntp-s">
        <Ic i="i-search" class="ic s" />
        <input
          type="text"
          role="combobox"
          aria-expanded={open() ? "true" : "false"}
          aria-autocomplete="list"
          aria-controls="isp-l"
          aria-activedescendant={options().length ? `isp-o-${at()}` : undefined}
          placeholder={t("asks.scope.filter")}
          aria-label={t("asks.scope.filterName")}
          value={query()}
          onInput={(e) => search(e.currentTarget.value)}
          onKeyDown={onKey}
          autocomplete="off"
          autocorrect="off"
          spellcheck="false"
        />
        <Show when={!phone()}>
          <Kbd keys={[modKey(), "J"]} />
        </Show>
      </div>
      <div class="ntp-l" id="isp-l" role="listbox" aria-label={t("asks.inbox")}>
        <Show when={options().length} fallback={<p class="ntp-none">{t("asks.scope.none")}</p>}>
          <For each={top()}>{(o, i) => optionOf(o, i(), true)}</For>
          <Show when={withAsks().length}>
            <div class="ntp-g" role="group" aria-label={t("asks.scope.withAsks")}>
              <span class="ntp-lbl" aria-hidden="true">
                {t("asks.scope.withAsks")}
              </span>
              <For each={withAsks()}>{(o, i) => optionOf(o, i() + lead(), true)}</For>
            </div>
          </Show>
          <Show when={withoutAsks().length}>
            <div class="ntp-g" role="group" aria-label={withAsks().length ? t("asks.scope.others") : t("asks.w.projects")}>
              <span class="ntp-lbl" aria-hidden="true">
                {withAsks().length ? t("asks.scope.others") : t("asks.w.projects")}
              </span>
              <For each={withoutAsks()}>{(o, i) => optionOf(o, i() + lead() + withAsks().length, false)}</For>
            </div>
          </Show>
        </Show>
      </div>
    </>
  );

  const pill = () => (
    <>
      <Lead o={here()} />
      <span class="ntp-pn" dir="auto">
        {here().name}
      </span>
      <Ic i="i-down" class="ic s ntp-chev" />
    </>
  );
  const label = () => t("asks.scope.here", { name: here().name });

  return (
    <Show
      when={!phone()}
      fallback={
        <>
          <button type="button" class={{ "ntp-pill": true, "isp-pill": true, open: open() }} aria-haspopup="dialog" aria-expanded={open() ? "true" : "false"} aria-label={label()} onClick={() => setOpen(true)}>
            {pill()}
          </button>
          <Sheet open={open()} title={t("asks.inbox")} onClose={() => setOpen(false)} class="ntp-sheet isp-sheet" initialFocus={toField() ? FIELD : "content"}>
            <div class="ntp isp">{list()}</div>
          </Sheet>
        </>
      }
    >
      <Popover open={open()} onOpenChange={(o: boolean) => setOpen(o)}>
        <PopoverTrigger class={open() ? "ntp-pill isp-pill open" : "ntp-pill isp-pill"} aria-label={label()} title={t("asks.scope.switch", { key: modKey() })}>
          {pill()}
        </PopoverTrigger>
        <PopoverContent class="ntp ntp-pop upop isp" side="bottom" align="start" sideOffset={6} collisionPadding={8} initialFocus={toField() ? FIELD : "content"} aria-label={t("asks.inbox")}>
          {list()}
        </PopoverContent>
      </Popover>
    </Show>
  );
}
