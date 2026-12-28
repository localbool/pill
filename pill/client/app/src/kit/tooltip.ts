// The app's one tooltip (wiki design-system-and-ux/tooltips): what an icon does, or a text says in full, beside the
// control under the pointer or the keyboard's focus. One element on the page's body for every screen, the sign-in page,
// the tray and the secret form included, so no screen mounts its own and none can be without it. It takes its words from
// what the page already has (`tipWords.ts`) and keeps the browser's own tip quiet meanwhile (`tipTitles.ts`).
//
// It is a layer over every sheet and menu, and part of none (`bindPersistentLayer`): opening one never raises the
// toasts, a press in one never dismisses what is under it, and Escape goes on to whoever else wants it. It is hidden from
// a screen reader, whom the control's own name tells the same.
//
//   data-tip="Remove"      the words, where the control's label says more than a tip should ("" for none)
//   data-tip-keys="⌘K"     its shortcut, where the words do not end in it
//   data-tip-side="end"    beside the control rather than over it (on it, or on what holds it)
//   data-tips="now"        at once, for all in it; "off": none for all in it

import { bindPersistentLayer, position } from "@ui-sdk/core";
import { tipTiming } from "./tipTiming";
import type { By, Timed } from "./tipTiming";
import { titleKeeper } from "./tipTitles";
import { isIconControl, isPressable, tipFor as wordsFor } from "./tipWords";
import type { TipWords } from "./tipWords";

type Tip = TipWords & Timed & { from: Element };

/** The tip's class: what `shell/navKeys.ts` passes over (`PASSIVE_LAYERS`). */
export const TIP = "u-tip";
const GAP = 8;
/** What floats over the page in a tone of its own: a menu, a popover, a picker. */
const FLOATS = '[popover], .u-on-float, .upop, [role="menu"], [role="listbox"]';
const MOVES = new Set(["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"]);
/** How long after a key that moves the focus a focus is still that key's. */
const MOVED_MS = 250;

const titles = titleKeeper<Element>();
const heard = new Set<(el: HTMLElement) => void>();
let shut: (() => void) | null = null;

/** The tip for what the pointer or the focus is on, as the host reads it (the tests and the layout lint ask it too). */
export const tipFor = (from: Element | null): TipWords | null => wordsFor(from, titles.of);

/** Closes the tip that is up, and any on its way: the screen changed, or another hover surface opened. */
export const closeTip = (): void => shut?.();

/** Tells `f` each time a tip opens, and beside what. Returns the way out. */
export function onTip(f: (el: HTMLElement) => void): () => void {
  heard.add(f);
  return () => void heard.delete(f);
}

/** Whether `target` is in an icon control inside `within` that has a tip of its own. */
export function tipInside(target: EventTarget | null, within: Element): boolean {
  for (let el = target instanceof Element ? target : null; el && el !== within; el = el.parentElement) if (isIconControl(el)) return tipFor(el)?.el === el;
  return false;
}

const phone = (): boolean => document.documentElement.dataset.uAt === "phone";

/** Whether a tip may stand beside `el` now. */
function mayShow(el: HTMLElement): boolean {
  if (!el.isConnected || phone() || el.closest("[inert]") || document.documentElement.dataset.dragging !== undefined) return false;
  if (el.closest('[aria-haspopup][aria-expanded="true"]')) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

/** Whether `el` is in a menu, a popover or a picker drawn in the tip's own `tone`, where the tip would not be told from it. */
function onTone(el: Element, tone: string): boolean {
  if (!el.closest(FLOATS)) return false;
  for (let at = el.parentElement; at; at = at.parentElement) {
    if (getComputedStyle(at).backgroundColor === tone) return true;
    if (at.hasAttribute("popover")) return false;
  }
  return false;
}

/** Puts the tooltips on the page, once. Returns the way out. */
export function installTips(): () => void {
  if (shut || typeof document === "undefined") return () => {};
  let host: HTMLElement | null = null;
  let said!: HTMLElement;
  let keys!: HTMLElement;
  let unbind = () => {};
  let place: ReturnType<typeof position> | null = null;
  let at = { x: 0, y: 0 };
  let watching = false;
  let movedAt = -Infinity;
  let frame = 0;

  const make = (): HTMLElement => {
    host = document.createElement("div");
    host.className = TIP;
    host.setAttribute("popover", "manual");
    host.setAttribute("aria-hidden", "true");
    said = document.createElement("span");
    said.className = "u-tip-w";
    // The words run their own way, whichever way the page does.
    said.dir = "auto";
    keys = document.createElement("span");
    keys.className = "u-tip-k";
    keys.dir = "ltr";
    host.append(said, keys);
    document.body.append(host);
    unbind = bindPersistentLayer(host);
    return host;
  };

  // ------------------------------------------------------------------ what changes under an open tip
  // Watched only while one is up or a title is blanked. Its own writes are taken out of the record as they are made, so
  // whatever it hears of a `title` is the app's.
  const watcher = new MutationObserver((records) => changed(records));
  const watch = (on: boolean) => {
    if (on === watching) return;
    watching = on;
    if (on) watcher.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["title", "data-tip", "data-tip-keys", "aria-label", "aria-expanded", "inert", "hidden", "data-dragging", "data-u-at"] });
    else watcher.disconnect();
  };
  const titled = (records: MutationRecord[]) => new Set(records.filter((r) => r.attributeName === "title").map((r) => r.target as Element));
  /** Writes titles, hearing first what the app wrote until now and never what this writes. */
  const writing = (write: () => void) => {
    if (watching) titles.heed(titled(watcher.takeRecords()));
    write();
    if (watching) watcher.takeRecords();
  };
  const changed = (records: MutationRecord[]) => {
    if (host && records.every((r) => host!.contains(r.target))) return;
    writing(() => titles.heed(titled(records)));
    const now = timing.up();
    if (!now) return;
    const next = mayShow(now.tip.el) ? tipFor(now.tip.el) : null;
    if (!next || next.el !== now.tip.el || next.shown) return timing.shut();
    if (next.words === now.tip.words && next.keys === now.tip.keys) return;
    Object.assign(now.tip, next);
    write(now.tip);
    place?.place();
  };

  const write = (tip: Tip) => {
    said.textContent = tip.words;
    keys.textContent = tip.keys ?? "";
  };

  const timing = tipTiming<Tip>(
    {
      open(tip, { still }) {
        // Read again: what it says may have changed while it waited.
        const now = mayShow(tip.el) ? tipFor(tip.el) : null;
        if (!now || now.el !== tip.el || now.shown) return false;
        Object.assign(tip, now);
        const el = host?.isConnected ? host : make();
        place?.();
        write(tip);
        const beside = tip.el.closest<HTMLElement>("[data-tip-side]");
        // Which way "end" is, is the way the control's own row runs.
        el.dir = getComputedStyle(beside ?? tip.el).direction;
        delete el.dataset.step;
        if (onTone(tip.el, getComputedStyle(el).backgroundColor)) el.dataset.step = "";
        if (still) delete el.dataset.cold;
        else el.dataset.cold = "";
        if (el.matches(":popover-open")) el.hidePopover();
        el.showPopover();
        place = position(tip.el, el, { side: beside?.dataset.tipSide === "end" ? "end" : "top", align: "center", sideOffset: GAP, collisionPadding: GAP });
        const r = tip.el.getBoundingClientRect();
        at = { x: r.left, y: r.top };
        watch(true);
        for (const f of [...heard]) f(tip.el);
        return true;
      },
      close() {
        place?.();
        place = null;
        if (host?.matches(":popover-open")) host.hidePopover();
      },
      quiet(tip) {
        watch(true);
        writing(() => titles.quiet(tip.from));
      },
      unquiet() {
        writing(() => titles.release());
        if (!timing.up()) watch(false);
      },
    },
    { now: () => performance.now(), after: (ms, run) => setTimeout(run, ms), stop: (t) => clearTimeout(t as ReturnType<typeof setTimeout>) },
  );

  const read = (from: Element): Tip | null => {
    const tip = tipFor(from);
    return tip && { ...tip, from, now: tip.el.closest<HTMLElement>("[data-tips]")?.dataset.tips === "now" };
  };
  const close = () => timing.shut();

  // ------------------------------------------------------------------ the pointer
  // Each event says what it is of (`pointerType`): an iPad with a trackpad has a finger too, and a finger opens none.
  const onOver = (e: PointerEvent) => {
    // A button held down: words being selected, something dragged. The press closed what was up.
    if (e.pointerType === "touch" || e.buttons !== 0 || phone()) return;
    const on = e.target instanceof Element ? e.target : null;
    held = onTheTip(e, on);
    if (held) {
      // What is under it keeps its own `title` quiet meanwhile.
      writing(() => titles.quiet(on!));
      return timing.hold();
    }
    timing.point(on && read(on));
  };
  // The tip takes no pointer of its own: a header's opens over the row of tools below it, and one there is still a hover
  // and a press away. The pointer may rest on it (WCAG 1.4.13) wherever it covers nothing to press.
  let held = false;
  const onTheTip = (e: PointerEvent, on: Element | null): boolean => {
    if (!on || !host || timing.up()?.by !== "pointer" || isPressable(on)) return false;
    const r = host.getBoundingClientRect();
    return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  };
  let last = { x: -1, y: -1 };
  const onMove = (e: PointerEvent) => {
    // A browser says a still pointer moved when the page under it did.
    if (e.pointerType === "touch" || (e.clientX === last.x && e.clientY === last.y)) return;
    last = { x: e.clientX, y: e.clientY };
    // Onto the tip, or off it, over one thing under both: no `pointerover` says so.
    if (timing.up() && held !== onTheTip(e, e.target instanceof Element ? e.target : null)) return onOver(e);
    timing.moved();
  };
  const onOut = (e: PointerEvent) => {
    // Out of the page, or into a frame in it.
    if (e.pointerType !== "touch" && !e.relatedTarget) timing.point(null);
  };
  const onDown = () => timing.shut(true);

  // ------------------------------------------------------------------ the keyboard
  const onKey = (e: KeyboardEvent) => {
    if (MOVES.has(e.key)) movedAt = performance.now();
    else if (e.key !== "Shift") movedAt = -Infinity;
    // Escape closes the tip and goes on: it is never taken here, so it closes the sheet under the tip in the same press.
    if (e.key === "Escape") timing.shut(true);
    else if ((e.key === "Enter" || e.key === " ") && timing.up()?.by === "keyboard") timing.shut(true);
  };
  const onFocus = (e: FocusEvent) => {
    const el = e.target instanceof Element ? e.target : null;
    const up = timing.up();
    if (up && el !== up.tip.el) timing.shut();
    cancelAnimationFrame(frame);
    if (!el || phone() || performance.now() - movedAt > MOVED_MS) return;
    // Next frame: the browser scrolls what took the focus into view after it says so, and a scroll closes the tip.
    frame = requestAnimationFrame(() => {
      if (document.activeElement !== el) return;
      const tip = read(el);
      if (tip?.el === el) timing.focus(tip);
    });
  };
  const onBlur = () => {
    cancelAnimationFrame(frame);
    if (timing.up()?.by === "keyboard") timing.focus(null);
  };
  const onScroll = (e: Event) => {
    const el = timing.up()?.tip.el;
    if (!el || !(e.target instanceof Node) || !e.target.contains(el)) return;
    const r = el.getBoundingClientRect();
    if (Math.abs(r.left - at.x) > 1 || Math.abs(r.top - at.y) > 1) timing.shut();
  };

  const off = new AbortController();
  const page = { capture: true, passive: true, signal: off.signal };
  document.addEventListener("pointerover", onOver, page);
  document.addEventListener("pointerout", onOut, page);
  document.addEventListener("pointermove", onMove, page);
  document.addEventListener("focusin", onFocus, page);
  document.addEventListener("focusout", onBlur, page);
  document.addEventListener("scroll", onScroll, page);
  document.addEventListener("dragstart", close, page);
  window.addEventListener("pointerdown", onDown, page);
  // Heard first, before a handler that stops the key; never stopped here.
  window.addEventListener("keydown", onKey, page);
  window.addEventListener("resize", close, page);
  window.addEventListener("blur", (e) => e.target === window && close(), page);

  shut = close;
  return () => {
    off.abort();
    cancelAnimationFrame(frame);
    close();
    watch(false);
    unbind();
    host?.remove();
    shut = null;
  };
}
