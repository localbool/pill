// Find in a Wiki doc (Wave N9a): ⌘F (Ctrl+F off a Mac), or the bar's search icon, opens one field floating at the top
// of the doc's pane. It finds in what the doc drew, as a thread's Find does (thread/search/highlight.ts: case and accents
// aside, across an element's edge), top to bottom: Enter the next match down, Shift+Enter the one up, Escape to close
// with the focus back where it was. Every match takes Find's one tint (unified.css `--u-find-*`), the one stepped onto
// set apart and brought clear of the bar. It goes as the doc goes: another doc, Edit, a new doc, the phone's list.

import { createEffect, createMemo, createSignal, onCleanup, onSettled, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { isImeComposing } from "../kit/ime";
import { Ic } from "../ui";
import { announce } from "../shell/Announcer";
import { paint, rangesIn, revealRange, unpaint } from "../thread/search/highlight";
import { findKeyLabel, formatFindCount, isPlatformFindKey, ownsFindKey, stepFindIndex } from "../kit/findInDoc";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/wiki";

/** The most matches painted at once: past it the rest are still stepped onto one by one. */
const PAINT_MOST = 2000;
/** The space kept between the bar and the match brought under it. */
const CLEAR = 12;

export interface WikiFindHost {
  /** The Wiki's own root (`.main.wk`, `data-find-host`): which screen ⌘F belongs to is asked of it. */
  root: () => HTMLElement | undefined;
  /** The doc's pane: it scrolls, and the bar floats at its top. */
  pane: () => HTMLElement | undefined;
  /** Whether there is a doc to find in now (reading it, its history, a sub-wiki's screen; never while editing). */
  can: () => boolean;
  /** What is on show (the doc or sub-wiki, in its wiki): Find closes as it changes. */
  doc: () => string | null;
}

export interface WikiFind {
  open: () => boolean;
  query: () => string;
  /** `3 / 18`, `0 / 0`, or nothing before anything is typed. */
  count: () => string;
  total: () => number;
  show: () => void;
  close: (restore?: boolean) => void;
  setQuery: (q: string) => void;
  step: (dir: 1 | -1) => void;
  bindInput: (el: HTMLInputElement) => void;
}

export function useWikiFind(host: WikiFindHost): WikiFind {
  const key = `wk-${Math.random().toString(36).slice(2, 10)}`;
  const [open, setOpen] = createSignal(false, { ownedWrite: true });
  const [query, setQueryNow] = createSignal("", { ownedWrite: true });
  const [at, setAt] = createSignal(0, { ownedWrite: true });
  const [total, setTotal] = createSignal(0, { ownedWrite: true });
  let input: HTMLInputElement | undefined;
  let opener: HTMLElement | null = null;
  let alive = true;
  let frame = 0;
  let revealNext = false;
  /** The doc's matches go to the first one at or under the top of what is on screen, not the doc's first. */
  let fromView = false;

  const content = (): Element | null => host.pane()?.querySelector(".wk-read") ?? null;
  /** How far down the pane the bar reaches: a match brought into view stands under it, never behind it. */
  const clearTop = (): number => {
    const pane = host.pane();
    const bar = pane?.querySelector(".wk-find");
    if (!pane || !bar) return 0;
    return Math.max(0, bar.getBoundingClientRect().bottom - pane.getBoundingClientRect().top + CLEAR);
  };

  const paintNow = () => {
    frame = 0;
    const reveal = revealNext;
    revealNext = false;
    if (!alive) return;
    const q = untrack(query);
    const root = content();
    if (!untrack(open) || !q.trim() || !root) {
      unpaint(key);
      if (untrack(total) !== 0) setTotal(0);
      return;
    }
    const all = rangesIn(root, q);
    let i = untrack(at);
    if (fromView && all.length) {
      fromView = false;
      const pane = host.pane();
      const top = pane ? pane.getBoundingClientRect().top + clearTop() : -Infinity;
      const first = all.findIndex((r) => r.getBoundingClientRect().bottom > top);
      i = first < 0 ? 0 : first;
    }
    i = all.length ? Math.min(Math.max(i, 0), all.length - 1) : 0;
    if (i !== untrack(at)) setAt(i);
    if (all.length !== untrack(total)) setTotal(all.length);
    const cur = all[i] ?? null;
    paint(key, all.slice(0, PAINT_MOST), cur);
    if (!reveal) return;
    // A step said aloud through the app's one announcer: "Match 3 of 18".
    announce(all.length ? t("wiki.find.match", { i: i + 1, n: all.length }) : t("wiki.find.none"));
    const pane = host.pane();
    if (cur && pane) revealRange(cur, pane, clearTop(), CLEAR);
  };
  /** Paints on the next frame (once however often it is asked); `reveal` brings the match into view and says it. */
  const repaint = (reveal = false) => {
    revealNext ||= reveal;
    if (frame || typeof requestAnimationFrame !== "function") return;
    frame = requestAnimationFrame(paintNow);
  };
  onCleanup(() => {
    alive = false;
    if (frame) cancelAnimationFrame(frame);
    unpaint(key);
  });

  // While Find is open, what the doc draws again is painted again: a diagram drawn, a fold opened, the row reloaded.
  const watching = createMemo(() => open() && !!query().trim());
  createEffect(watching, (on) => {
    if (!on) {
      unpaint(key);
      return;
    }
    const root = content();
    if (!root || typeof MutationObserver === "undefined") return;
    const mo = new MutationObserver(() => repaint());
    mo.observe(root, { childList: true, subtree: true, characterData: true });
    return () => mo.disconnect();
  });

  const show = () => {
    if (!untrack(host.can)) return;
    const was = typeof document !== "undefined" ? document.activeElement : null;
    if (was instanceof HTMLElement && was !== document.body && !was.closest(".wk-find")) opener = was;
    if (!untrack(open)) setOpen(true);
    const focusIn = () => {
      input?.focus({ preventScroll: true });
      input?.select();
    };
    // The bar is drawn once the flush has run: at once after it, or a frame on when it was not drawn yet.
    queueMicrotask(() => (input?.isConnected ? focusIn() : requestAnimationFrame(focusIn)));
    if (untrack(query).trim()) repaint();
  };
  const close = (restore = true) => {
    if (!untrack(open)) return;
    // The focus anywhere in the bar (the field, Previous, Next, ✕) goes back as it closes, never to the body.
    const hadFocus = !!input?.closest(".wk-find")?.contains(input.ownerDocument.activeElement);
    setOpen(false);
    setQueryNow("");
    setAt(0);
    setTotal(0);
    unpaint(key);
    // The bar goes from under the focus: back to what had it, else the bar's own Find icon; never the document's body.
    if (restore && hadFocus) {
      const back = opener;
      const land = () => (back?.isConnected ? back : host.root()?.querySelector<HTMLElement>(".wk-find-open"))?.focus({ preventScroll: true });
      queueMicrotask(() => requestAnimationFrame(land));
    }
    opener = null;
  };
  const setQuery = (q: string) => {
    setQueryNow(q);
    setAt(0);
    fromView = true;
    repaint(!!q.trim());
  };
  const step = (dir: 1 | -1) => {
    const n = untrack(total);
    if (!untrack(query).trim()) return;
    // A step before the first paint steps from the match it is on, not the one under the top of the view.
    fromView = false;
    if (n) setAt(stepFindIndex(untrack(at), n, dir));
    repaint(true);
  };

  // Another doc, Edit or a new doc, the phone's list, the Docs sheet over the pane: Find closes and its tint goes.
  createEffect(
    () => `${host.can() ? "1" : "0"}\u0000${host.doc() ?? ""}`,
    (now, was) => {
      if (was === undefined || now === was) return;
      close(false);
    },
  );

  // ⌘F (Ctrl+F off a Mac): the Wiki's own Find while the press is its own (kit/findInDoc.ts), never the browser's. Again
  // while the bar is up, the words in it are chosen to type over.
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || !isPlatformFindKey(e)) return;
    if (!ownsFindKey(host.root(), e.target, untrack(host.can))) return;
    e.preventDefault();
    show();
  };
  if (typeof document !== "undefined") {
    document.addEventListener("keydown", onKey);
    onCleanup(() => document.removeEventListener("keydown", onKey));
  }

  return {
    open,
    query,
    count: () => formatFindCount(at(), total(), query()),
    total,
    show,
    close,
    setQuery,
    step,
    bindInput: (el) => void (input = el),
  };
}

/** The bar's search icon: a finger's way in, and the mouse's, where ⌘F is not pressed. */
export function WikiFindOpen(props: { find: WikiFind }): JSX.Element {
  const label = () => t("wiki.find.inDocKey", { key: findKeyLabel() });
  return (
    <button
      type="button"
      class="wk-ib wk-find-open"
      aria-label={t("wiki.find.inDoc")}
      title={label()}
      aria-pressed={props.find.open() ? "true" : "false"}
      onClick={() => (props.find.open() ? props.find.close() : props.find.show())}
    >
      <Ic i="i-search" class="ic" />
    </button>
  );
}

/**
 * The bar, floating at the top of the doc's pane: lifted by the float shadow, never bordered. Its height is told to
 * the pane (`--wk-find-h`; the pane's own `data-wk-find-open` is bound by Wiki.tsx in the same flush, so the doc never
 * stands a frame under the bar) so the doc's first lines stand under it (wiki.css).
 */
export function WikiFindBar(props: { find: WikiFind }): JSX.Element {
  const f = props.find;
  let bar: HTMLDivElement | undefined;
  let field: HTMLInputElement | undefined;
  let ro: ResizeObserver | undefined;
  let pane: HTMLElement | null = null;
  const tell = () => {
    if (!pane || !bar) return;
    const h = Math.ceil(bar.getBoundingClientRect().height);
    if (h > 0) pane.style.setProperty("--wk-find-h", `${h}px`);
  };
  onSettled(() => {
    pane = bar?.closest<HTMLElement>(".wk-pane") ?? null;
    if (!pane) return;
    tell();
    if (typeof ResizeObserver === "function" && bar) (ro = new ResizeObserver(tell)).observe(bar);
  });
  onCleanup(() => {
    ro?.disconnect();
    pane?.style.removeProperty("--wk-find-h");
  });
  // On the whole bar: Escape closes from any of its controls; Enter steps only from the field (on Previous, Next or ✕
  // it is the button's own click, never a second step).
  const onKey = (e: KeyboardEvent) => {
    if (isImeComposing(e)) return;
    if (e.key === "Enter") {
      if (e.target !== field) return;
      e.preventDefault();
      f.step(e.shiftKey ? -1 : 1);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      f.close();
    }
  };
  return (
    <div class="wk-find-dock" data-find-skip="">
      <div class="wk-find-float">
        <div class="wk-find u-on-float" role="search" aria-label={t("wiki.find.inDoc")} ref={(el) => (bar = el)} onKeyDown={onKey}>
          <Ic i="i-search" class="ic wk-find-ic" />
          <input
            ref={(el) => {
              field = el;
              f.bindInput(el);
            }}
            class="wk-find-in"
            type="search"
            enterkeyhint="search"
            aria-label={t("wiki.find.inDoc")}
            placeholder={t("wiki.find.name")}
            autocomplete="off"
            autocorrect="off"
            spellcheck="false"
            maxlength={500}
            value={f.query()}
            onInput={(e) => f.setQuery(e.currentTarget.value)}
          />
          {/* Said aloud through the app's one announcer (shell/Announcer), never a live region beside the bar. */}
          <span class="wk-find-n num">
            {f.count()}
          </span>
          <button type="button" class="u-ib wk-find-b" aria-label={t("wiki.find.previous")} title={t("wiki.find.previousKey")} disabled={!f.total()} onClick={() => f.step(-1)}>
            <Ic i="i-upc" class="ic" />
          </button>
          <button type="button" class="u-ib wk-find-b" aria-label={t("wiki.find.next")} title={t("wiki.find.nextKey")} disabled={!f.total()} onClick={() => f.step(1)}>
            <Ic i="i-down" class="ic" />
          </button>
          <button type="button" class="u-ib wk-find-b" aria-label={t("wiki.find.close")} title={t("wiki.find.closeKey")} onClick={() => f.close()}>
            <Ic i="i-x" class="ic" />
          </button>
        </div>
      </div>
    </div>
  );
}
