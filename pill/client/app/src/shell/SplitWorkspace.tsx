// Two threads side by side (Wave N12): the divider between them, each pane's bar (its focus cue and its tools) and the
// picker that chooses the second pane's thread. Both panes stay the frame's own children (`.app.r27 > .th.pane`, the
// primary from the route's screen, the secondary drawn here), so every rule the frame has for its one pane (gutters,
// container queries, the composer's height, a file beside) holds for each of the two unchanged; the share, `--sp-r`,
// sizes them. `.sp-ws` is the host they share, measured for the divider and the ratio's floor.

import { For, Show, createEffect, createMemo, createSignal, onCleanup, onSettled, untrack } from "solid-js";
import "../i18n/catalogs/en/panels";
import { t } from "../i18n/t";
import { isImeComposing } from "../kit/ime";
import { phone } from "../route";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { ThreadPane } from "../thread/Thread";
import { useModel } from "../model";
import { cancelWarmIntent, useRows, warm, warmIntent } from "../sync";
import { Ic, now, str } from "../ui";
import { shortAgo, lastTurnAt } from "./threadOrder";
import { shieldHolder } from "./dragShield";
import { onHubSwitch } from "./hubSwitch";
import { KEEP_ALIVE_DESKTOP, KEEP_ALIVE_PHONE, NO_PANES, dropParked, keepPanes } from "./keptPanes";
import type { KeptPanes } from "./keptPanes";
import { searchableThread } from "../thread/search/model";
import {
  activePane,
  bindSplitPrimary,
  canSplitPane,
  closeSplitPane,
  closeSplitPicker,
  commitSplitRatio,
  detachMiniPill,
  effectiveRatio,
  host,
  notePrimary,
  openInSplitPane,
  openSplitPicker,
  pickerOpen,
  previewSplitRatio,
  primary,
  rankThreads,
  ratioAt,
  ratioBounds,
  recent,
  setActiveSplitPane,
  setSplitHost,
  shownSecondary,
  splitShown,
  stepRatio,
  swapSplitPanes,
  DEFAULT_RATIO,
} from "./splitPane";
import type { PaneRole, PaneThread, SplitPaneContext } from "./splitPane";

/**
 * The start pane's share, held to the host's floor, as the style of each that is placed by it: both thread panes
 * (`SplitPaneContext.share`), the picker's pane and the divider. It is not inherited (design/split-pane.css).
 */
const splitStyle = (): { "--sp-r"?: string } => (splitShown() ? { "--sp-r": String(effectiveRatio()) } : {});

const isRtl = (el: Element | null | undefined): boolean => !!el && typeof getComputedStyle !== "undefined" && getComputedStyle(el).direction === "rtl";

function contextOf(role: PaneRole): SplitPaneContext {
  return {
    role,
    active: () => activePane() === role,
    onFocus: () => setActiveSplitPane(role),
    sibling: () => (role === "primary" ? (shownSecondary()?.id ?? null) : (primary()?.id ?? null)),
    bar: () => <SplitBar role={role} />,
    share: splitStyle,
  };
}

/** What the primary pane is told while two panes are up (App.tsx). */
export const primarySplit: SplitPaneContext = contextOf("primary");
const secondarySplit: SplitPaneContext = contextOf("secondary");

/**
 * The thread the address opens, alone or as the first of two panes, and those opened before it, kept mounted out of sight
 * (`keptPanes.ts`) so going back to one draws it at once: what App.tsx draws, on every screen (`id` null where the screen
 * is no thread's: all are out of sight then, and back from there is as fast).
 *
 * A thread is mounted once: one opened in the second pane is let go of here in the same moment. Another hub, or a
 * sign-out, lets go of every one out of sight.
 */
export function PrimaryThreadPane(props: { id: string | null }): JSX.Element {
  const active = createMemo(() => props.id);
  const beside = createMemo(() => (splitShown() ? (shownSecondary()?.id ?? null) : null));
  const [dropped, setDropped] = createSignal(0, { ownedWrite: true });
  onCleanup(onHubSwitch(() => setDropped((n) => n + 1)));
  let seen = untrack(dropped);
  const kept = createMemo<KeptPanes>((was) => {
    const now = dropped();
    const from = now === seen ? (was ?? NO_PANES) : dropParked(was ?? NO_PANES, active());
    seen = now;
    return keepPanes(from, active(), phone() ? KEEP_ALIVE_PHONE : KEEP_ALIVE_DESKTOP, beside());
  });
  return <For each={kept().order}>{(id) => <ThreadPane id={id} parked={() => active() !== id} split={active() === id && splitShown() ? primarySplit : undefined} />}</For>;
}

/** A thread's project, in words: its project's name, or Home. */
function useProjectName(): (project: string | null | undefined) => string {
  const m = useModel();
  return (project) => (project ? str(m.projects().find((p) => p.id === project)?.name) || t("common.project") : t("common.home"));
}

/** One pane's bar: the pane's place, the focus cue, and its tools (the second pane's switch, swap, detach and close). */
function SplitBar(props: { role: PaneRole }): JSX.Element {
  const name = useProjectName();
  const secondary = () => props.role === "secondary";
  const thread = () => (secondary() ? shownSecondary() : primary());
  const active = () => activePane() === props.role;
  let switchBtn: HTMLButtonElement | undefined;
  // The picker over the second pane closes on a press anywhere outside it (its own Switch thread button toggles it).
  createEffect(
    () => secondary() && pickerOpen() && !!shownSecondary(),
    (open) => {
      if (!open || typeof document === "undefined") return;
      const away = (e: PointerEvent) => {
        const t = e.target instanceof Element ? e.target : null;
        if (t && (t.closest(".sp-pop") || (switchBtn && switchBtn.contains(t)))) return;
        closeSplitPicker();
      };
      document.addEventListener("pointerdown", away, true);
      return () => document.removeEventListener("pointerdown", away, true);
    },
  );
  return (
    <div class="sp-bar" data-role={props.role} data-active={active() ? "" : undefined} role="group" aria-label={secondary() ? t("panels.split.second") : t("panels.split.first")}>
      <Show when={secondary()}>
        <button
          type="button"
          class="sp-sw"
          ref={(el: HTMLButtonElement) => (switchBtn = el)}
          aria-haspopup="listbox"
          aria-expanded={pickerOpen() ? "true" : "false"}
          aria-controls={pickerOpen() ? "sp-pick-list" : undefined}
          onClick={() => (pickerOpen() ? closeSplitPicker() : openPicker())}
        >
          <span>{t("panels.split.switch")}</span>
          <Ic i="i-down" class="ic s sp-sw-c" />
        </button>
      </Show>
      <span class="sp-lbl one">{name(thread()?.project)}</span>
      <Show when={active()}>
        <span class="sp-tok">{t("panels.split.active")}</span>
      </Show>
      <span class="sp-tools">
        <Show when={secondary()}>
          <button type="button" class="ib sp-ib" aria-label={t("panels.split.swap")} title={t("panels.split.swap")} onClick={() => swapSplitPanes()}>
            <Ic i="i-swap" class="ic s" />
          </button>
        </Show>
        <button type="button" class="ib sp-ib" aria-label={t("panels.split.detach")} title={t("panels.split.detach")} onClick={() => thread() && detachMiniPill(thread()!.id, thread()!.project)}>
          <Ic i="i-small" class="ic s" />
        </button>
        <Show when={secondary()}>
          <button type="button" class="ib sp-ib" aria-label={t("panels.split.close")} title={t("panels.split.close")} onClick={(e) => closeSplitPane(e.shiftKey)}>
            <Ic i="i-x" class="ic s" />
          </button>
        </Show>
      </span>
      <Show when={secondary() && pickerOpen() && !!shownSecondary()}>
        <div class="sp-pop">
          <SplitPicker
            onClose={() => {
              closeSplitPicker();
              switchBtn?.focus({ preventScroll: true });
            }}
          />
        </div>
      </Show>
    </div>
  );
  function openPicker() {
    // The same state the shortcut opens: the picker over the second pane's thread.
    openSplitPicker();
  }
}

/**
 * The threads to open beside: recent ones across every project and Home, filtered as the member types; Up and Down
 * move through them, Enter opens one, Escape closes the picker (or the split, where the picker is the pane).
 */
function SplitPicker(props: { onClose: () => void; slot?: boolean }): JSX.Element {
  const name = useProjectName();
  const rows = useRows("thread", () => ({ kind: "thread", order: [{ field: "last_at", desc: true }], limit: 80 }));
  const [q, setQ] = createSignal("", { ownedWrite: true });
  // The highlighted row, by its thread: a live row moving or the list re-sorting by activity never moves it to another
  // thread; it goes back to the first row only when the words change, or when its thread leaves the list.
  const [sel, setSel] = createSignal<string | null>(null, { ownedWrite: true });
  const items = createMemo(() => {
    const open = rows()
      .filter((r: Row) => str(r.state) !== "archived" && !r.parent && !r.assistant && searchableThread(r))
      .map((r: Row) => ({ id: str(r.id), title: str(r.title) || t("common.untitledThread"), project: name(str(r.project) || null), projectId: str(r.project) || null, at: lastTurnAt(r) }));
    return rankThreads(open, q(), recent(), [primary()?.id ?? null, shownSecondary()?.id ?? null]).slice(0, 40);
  });
  createEffect(q, (_, was) => void (was !== undefined && setSel(null)));
  // The row the arrow keys rest on is the one Enter opens: warmed as a pointer resting on it would.
  createEffect(sel, (id) => {
    if (!id) return;
    warmIntent(id);
    return () => cancelWarmIntent(id);
  });
  const at = createMemo(() => {
    const id = sel();
    const i = id ? items().findIndex((it) => it.id === id) : -1;
    return i < 0 ? 0 : i;
  });
  const setAt = (i: number) => setSel(untrack(items)[i]?.id ?? null);
  let input: HTMLInputElement | undefined;
  let list: HTMLUListElement | undefined;
  onSettled(() => {
    requestAnimationFrame(() => input?.focus({ preventScroll: true }));
  });
  const pick = (i: number) => {
    const it = untrack(items)[i];
    if (it) openInSplitPane(it.id, it.projectId);
  };
  const onKey = (e: KeyboardEvent) => {
    const n = untrack(items).length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!n) return;
      const next = (untrack(at) + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
      setAt(next);
      list?.querySelector(`#sp-opt-${next}`)?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && !isImeComposing(e)) {
      e.preventDefault();
      pick(untrack(at));
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      props.onClose();
    }
  };
  return (
    <div class="sp-pick" data-slot={props.slot ? "" : undefined}>
      <div class="sp-pick-box">
        <Ic i="i-search" class="ic s sp-pick-ic" />
        <input
          ref={(el: HTMLInputElement) => (input = el)}
          class="sp-pick-q"
          type="search"
          placeholder={t("panels.split.find")}
          aria-label={t("panels.split.find")}
          role="combobox"
          aria-autocomplete="list"
          aria-controls="sp-pick-list"
          aria-expanded="true"
          aria-activedescendant={items().length ? `sp-opt-${at()}` : undefined}
          spellcheck="false"
          autocorrect="off"
          autocapitalize="off"
          autocomplete="off"
          value={q()}
          onInput={(e) => setQ(e.currentTarget.value)}
          onKeyDown={onKey}
        />
      </div>
      <ul class="sp-pick-l" id="sp-pick-list" role="listbox" aria-label={t("common.threads")} ref={(el: HTMLUListElement) => (list = el)}>
        <For each={items()} keyed={(it) => it.id}>
          {(it, i) => (
            <li
              id={`sp-opt-${i()}`}
              class="sp-opt"
              role="option"
              aria-selected={i() === at() ? "true" : "false"}
              onPointerMove={() => i() !== at() && setAt(i())}
              onPointerEnter={() => warmIntent(it().id)}
              onPointerLeave={() => cancelWarmIntent(it().id)}
              onPointerDown={() => warm(it().id)}
              onClick={() => pick(i())}
            >
              <span class="sp-opt-t one">{it().title}</span>
              <span class="sp-opt-p one">{it().project}</span>
              <span class="sp-opt-a num">{shortAgo(it().at, now())}</span>
            </li>
          )}
        </For>
      </ul>
      <Show when={!items().length}>
        <p class="sp-pick-none">{t("panels.split.none")}</p>
      </Show>
    </div>
  );
}

/** The divider: dragged, or moved with the arrow keys; a double press or Home evens the panes. */
function SplitDivider(): JSX.Element {
  let el: HTMLDivElement | undefined;
  const shield = shieldHolder();
  let drag: { id: number; x0: number; moved: boolean } | null = null;
  let raf = 0;
  let pendingX = 0;
  const hostBox = () => (el?.parentElement?.querySelector<HTMLElement>(":scope>.sp-ws") ?? null)?.getBoundingClientRect() ?? null;
  const end = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (drag?.moved) {
      const b = hostBox();
      if (b) commitSplitRatio(ratioAt(pendingX, b.left, b.width, isRtl(el)), b.width);
    }
    drag = null;
    shield(false);
  };
  onCleanup(() => {
    if (raf) cancelAnimationFrame(raf);
    shield(false);
  });
  const bounds = () => ratioBounds(host());
  return (
    <div
      ref={(e: HTMLDivElement) => (el = e)}
      class="sp-div"
      style={splitStyle()}
      role="separator"
      tabindex="0"
      aria-orientation="vertical"
      aria-label={t("panels.split.resize")}
      aria-valuemin={bounds().min}
      aria-valuemax={bounds().max}
      aria-valuenow={Math.round(effectiveRatio() * 100)}
      onPointerDown={(e) => {
        if (e.button !== 0 || !el) return;
        e.preventDefault();
        el.setPointerCapture(e.pointerId);
        drag = { id: e.pointerId, x0: e.clientX, moved: false };
        pendingX = e.clientX;
      }}
      onPointerMove={(e) => {
        if (!drag || e.pointerId !== drag.id) return;
        if (!drag.moved && Math.abs(e.clientX - drag.x0) < 3) return;
        if (!drag.moved) {
          drag.moved = true;
          shield(true);
          el?.setAttribute("data-dragging", "");
        }
        pendingX = e.clientX;
        if (raf) return;
        raf = requestAnimationFrame(() => {
          raf = 0;
          const b = hostBox();
          if (b) previewSplitRatio(ratioAt(pendingX, b.left, b.width, isRtl(el)), b.width);
        });
      }}
      onPointerUp={() => {
        el?.removeAttribute("data-dragging");
        end();
      }}
      onPointerCancel={() => {
        el?.removeAttribute("data-dragging");
        end();
      }}
      onDblClick={() => commitSplitRatio(DEFAULT_RATIO, host())}
      onKeyDown={(e) => {
        const next = stepRatio(effectiveRatio(), e.key, e.shiftKey, isRtl(el));
        if (next === null) return;
        e.preventDefault();
        commitSplitRatio(next, host());
      }}
    />
  );
}

/** The host both panes share, measured as it is resized: its width is the ratio's floor and the divider's range. */
function SplitHost(): JSX.Element {
  let ro: ResizeObserver | undefined;
  onCleanup(() => ro?.disconnect());
  return (
    <div
      class="sp-ws"
      aria-hidden="true"
      ref={(el: HTMLDivElement) => {
        if (typeof ResizeObserver === "undefined") return;
        ro?.disconnect();
        ro = new ResizeObserver(() => setSplitHost(el.getBoundingClientRect().width));
        ro.observe(el);
      }}
    />
  );
}

/** The second pane while it has no thread: its bar and the picker, filling the pane. */
function PickSlot(): JSX.Element {
  return (
    <section
      class="sp-pick-slot"
      style={splitStyle()}
      data-split-role="secondary"
      data-split-active={activePane() === "secondary" ? "" : undefined}
      aria-label={t("panels.split.openBeside")}
      onPointerDown={() => setActiveSplitPane("secondary")}
      onFocusIn={() => setActiveSplitPane("secondary")}
    >
      <div class="sp-bar" data-role="secondary" data-active={activePane() === "secondary" ? "" : undefined} role="group" aria-label={t("panels.split.second")}>
        <span class="sp-lbl one">{t("panels.split.beside")}</span>
        <Show when={activePane() === "secondary"}>
          <span class="sp-tok">{t("panels.split.active")}</span>
        </Show>
        <span class="sp-tools">
          <button type="button" class="ib sp-ib" aria-label={t("panels.split.close")} title={t("panels.split.close")} onClick={() => closeSplitPane()}>
            <Ic i="i-x" class="ic s" />
          </button>
        </span>
      </div>
      <SplitPicker slot onClose={() => closeSplitPane()} />
    </section>
  );
}

/**
 * The split's own parts, drawn by the frame after its screen: only the measured host while one pane is up. `primary`
 * is the route's thread (none on any other screen), read through as the primary pane's, never copied by an effect.
 */
export function SplitWorkspace(props: { primary: () => PaneThread | null }): JSX.Element {
  bindSplitPrimary(props.primary);
  // Each new primary thread is kept among the recent ones, and a thread the route moved onto from the second pane is
  // written as stepped across (what `shownSecondary` already draws).
  createEffect(
    () => props.primary(),
    (p) => notePrimary(p),
  );
  // No room for two any more (a window narrowed, an iPad turned upright): the picker over the second pane goes too.
  createEffect(canSplitPane, (ok) => void (!ok && closeSplitPicker()));
  return (
    <>
      {/* Measured on every wide screen, so whether two panes fit is known before the split is asked for. */}
      <Show when={!phone()}>
        <SplitHost />
      </Show>
      <Show when={splitShown()}>
        <SplitDivider />
        <Show when={shownSecondary()?.id} keyed fallback={<PickSlot />}>
          {(id) => <ThreadPane id={id} split={secondarySplit} />}
        </Show>
      </Show>
    </>
  );
}
