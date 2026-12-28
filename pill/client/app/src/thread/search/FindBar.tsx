// The Find bar (wiki engineering/in-thread-search §1, Wave F): one field floating under the screen's head, its count
// (`3 / 18`), `↑` older and `↓` newer (Shift+Enter, Enter), Escape to close, and quiet switches under it: `Include
// linked`, `Tool output`, `N in earlier edits` once an edit hides some, and `Search more` when the hub read each entry
// and has more to read. Shadow only, never a border with it; on a phone it runs the screen's width.

import { Show, onCleanup, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { isImeComposing } from "../../kit/ime";
import { t } from "../../i18n/t";
import "../../i18n/catalogs/en/thread";
import type { Key } from "../../i18n/types";
import { Ic } from "../../ui";
import type { ThreadSearch } from "./useThreadSearch";
import "./search.css";

const FIND_IN = {
  thread: "thread.search.in.thread",
  task: "thread.search.in.task",
  chat: "thread.search.in.chat",
  run: "thread.search.in.run",
  conversation: "thread.search.in.conversation",
} as const satisfies Record<string, Key>;

export interface FindBarProps {
  find: ThreadSearch;
  /** What is searched, for the field's name. */
  what?: keyof typeof FIND_IN;
  /** `Include linked` offered (a run finds in what it drew, and has none). */
  linked?: boolean;
  /** `Tool output` offered. */
  tools?: boolean;
  /** `↑` and `↓` offered: a list of matches in place (a task's) is opened from the list, not stepped through. */
  steps?: boolean;
}

/**
 * While the bar floats over a screen, the screen keeps its top clear of it (wiki §1.3; Step 3 V-P1-1): the bar's height
 * is told to the screen it floats in (`--tf-h` and `data-tf-open` on the dock's parent), and the screen's scroller is
 * padded by it (search.css), so the first message stands whole under the bar at the top of the thread.
 */
/**
 * The bars open in each screen: a thread and a run opened over it share one (`section.th`), and either may close
 * while the other is still up (Review 2 Minor 3). The tallest bar shown is the one the screen keeps clear of; a bar
 * hidden under a pushed screen (0px) counts for nothing.
 */
const openBars = new WeakMap<HTMLElement, Map<HTMLElement, "thread" | "run">>();
function tellHost(host: HTMLElement): void {
  const bars = openBars.get(host);
  if (!bars?.size) {
    host.removeAttribute("data-tf-open");
    host.style.removeProperty("--tf-h");
    host.style.removeProperty("--tf-at");
    return;
  }
  const shown = [...bars.keys()].map((b) => ({ b, h: b.getBoundingClientRect().height })).filter((x) => x.h > 0);
  const tallest = Math.max(0, ...shown.map((x) => x.h));
  // Which bars are up, by their screen (`thread`, `run`): each screen's scroller keeps clear of its own bar only
  // (Review 2b M-b; search.css).
  host.setAttribute("data-tf-open", [...new Set(bars.values())].sort().join(" "));
  // Only a bar on screen says how tall it is: one hidden under a pushed screen keeps the last height told.
  if (!shown.length) return;
  host.style.setProperty("--tf-h", `${Math.ceil(tallest)}px`);
  // Where the dock stands in the screen, under a head of any height: the phone's sheet of results starts below the bar.
  const top = host.getBoundingClientRect().top;
  host.style.setProperty("--tf-at", `${Math.ceil(Math.max(0, ...shown.map((x) => (x.b.closest(".tf-dock")?.getBoundingClientRect().top ?? top) - top)))}px`);
}

/**
 * While the bar floats over a screen, the screen keeps its top clear of it (wiki §1.3; Step 3 V-P1-1): the bar's height
 * is told to the screen it floats in (`--tf-h` and `data-tf-open` on the dock's parent), and the screen's scroller is
 * padded by it (search.css), so the first message stands whole under the bar at the top of the thread.
 */
function Measured(props: { children: JSX.Element }): JSX.Element {
  let el: HTMLDivElement | undefined;
  let ro: ResizeObserver | undefined;
  let host: HTMLElement | null = null;
  onSettled(() => {
    host = el?.closest(".tf-dock")?.parentElement ?? null;
    if (!host || !el) return;
    let bars = openBars.get(host);
    if (!bars) openBars.set(host, (bars = new Map()));
    bars.set(el, el.closest(".tf-dock")?.classList.contains("tf-run") ? "run" : "thread");
    tellHost(host);
    if (typeof ResizeObserver !== "undefined") {
      const h = host;
      ro = new ResizeObserver(() => tellHost(h));
      ro.observe(el);
      // What stands over the dock (the head's lines, a strip under it) moves the bar and never resizes it: the messages
      // under it give that room up. By their border box, as the room kept for the bar itself is their padding.
      for (const m of h.querySelectorAll(":scope > .msgs")) ro.observe(m, { box: "border-box" });
    }
  });
  onCleanup(() => {
    ro?.disconnect();
    if (!host || !el) return;
    openBars.get(host)?.delete(el);
    tellHost(host);
  });
  return (
    <div class="tf-measure" ref={(e) => (el = e)}>
      {props.children}
    </div>
  );
}

export function FindBar(props: FindBarProps): JSX.Element {
  const f = props.find;
  const what = () => t(FIND_IN[props.what ?? "thread"]);
  const none = () => f.count() === "0 / 0";
  const onKey = (e: KeyboardEvent) => {
    if (isImeComposing(e)) return;
    if (e.key === "Enter") {
      e.preventDefault();
      f.step(e.shiftKey);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      f.close();
    } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && f.preview()) {
      e.preventDefault();
      f.stepThread(e.key === "ArrowDown");
    }
  };
  return (
    <Show when={f.open()}>
      <Measured>
      <div class="tf-bar u-on-float" role="search" aria-label={what()} data-find-skip="">
        <div class="tf-row">
          <Ic i="i-search" class="u-ic tf-ic" />
          <input
            ref={(el) => f.bindInput(el)}
            class="tf-in"
            type="search"
            enterkeyhint="search"
            aria-label={what()}
            placeholder={t("thread.search.find")}
            autocomplete="off"
            autocorrect="off"
            spellcheck="false"
            maxlength={500}
            value={f.query()}
            onInput={(e) => f.setQuery(e.currentTarget.value)}
            onKeyDown={onKey}
          />
          {/* Said aloud through the app's one announcer (shell/Announcer), never a live region beside the bar's controls. */}
          <span class="tf-n num" aria-busy={f.busy() ? "true" : undefined} data-none={none() ? "" : undefined}>
            {f.failed() ? t("thread.search.failed") : f.count()}
          </span>
          <Show when={props.steps !== false}>
            <button type="button" class="u-ib tf-b" aria-label={t("thread.search.older")} title={t("thread.search.olderKey")} disabled={!f.query().trim()} onClick={() => f.step(true)}>
              <Ic i="i-upc" class="u-ic" />
            </button>
            <button type="button" class="u-ib tf-b" aria-label={t("thread.search.newer")} title={t("thread.search.newerKey")} disabled={!f.query().trim()} onClick={() => f.step(false)}>
              <Ic i="i-down" class="u-ic" />
            </button>
          </Show>
          <button type="button" class="u-ib tf-b" aria-label={t("thread.search.close")} title={t("thread.search.closeKey")} onClick={() => f.close()}>
            <Ic i="i-x" class="u-ic" />
          </button>
        </div>
        <Show when={props.linked !== false || props.tools !== false || f.earlierHits() > 0 || f.switches().earlier || f.canSearchMore()}>
          <div class="tf-opts" role="group" aria-label={t("thread.search.options")}>
            <Show when={props.linked !== false}>
              <button type="button" class="tf-t" aria-pressed={f.switches().linked ? "true" : "false"} onClick={() => f.toggle("linked")}>
                {t("thread.search.linked")}
              </button>
            </Show>
            <Show when={props.tools !== false}>
              <button type="button" class="tf-t" aria-pressed={f.switches().tools ? "true" : "false"} onClick={() => f.toggle("tools")}>
                {t("thread.search.tools")}
              </button>
            </Show>
            <Show when={f.earlierHits() > 0 || f.switches().earlier}>
              <button type="button" class="tf-t" aria-pressed={f.switches().earlier ? "true" : "false"} onClick={() => f.toggle("earlier")}>
                <span class="num">{f.earlierHits()}</span> {t("thread.search.earlier")}
              </button>
            </Show>
            <Show when={f.canSearchMore()}>
              <button type="button" class="tf-t tf-more" disabled={f.busy()} onClick={() => f.searchMore()}>
                {t("thread.search.more")}
              </button>
            </Show>
          </div>
        </Show>
      </div>
      </Measured>
    </Show>
  );
}

/** The head's Find control: the phone's and a finger's way in, where there is no ⌘F. */
export function FindButton(props: { find: ThreadSearch; class?: string }): JSX.Element {
  return (
    <button
      type="button"
      class={`u-ib tf-open${props.class ? ` ${props.class}` : ""}`}
      aria-label={t("thread.search.find")}
      aria-pressed={props.find.open() ? "true" : "false"}
      onClick={() => (props.find.open() ? props.find.close() : props.find.show(true))}
    >
      <Ic i="i-search" class="u-ic" />
    </button>
  );
}
