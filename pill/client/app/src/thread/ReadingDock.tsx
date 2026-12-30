// Where the reader is in a long discussion, on one line over the top of its messages: the question being answered, once
// its own bubble has gone above the top (the bubble, docked: the same side, one line). A press goes back to it. In flow
// it takes no room, so nothing moves as it comes and goes.
//
// It lies over the messages and is no part of their scroller (a grid: a sticky row of one never leaves its own cell), so
// it must never stop a scroll that begins on it. Where a finger is the main pointer it lets the touch through (discussions.css),
// so a swipe is the messages' own, and the tap that lands on them where it stands is taken here. A mouse's wheel over it
// is handed on.

import { Show, createEffect, createSignal, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { t } from "../i18n/t";
import { SLIDE_MS } from "../shell/viewport";
import "../i18n/catalogs/en/thread";

/** How far past the line a finger's tap still counts (px): 44 tall in all, as its `::after` reaches. */
const REACH = 4;
/** How far a press may move and still be a tap (px): more is a drag, a mouse's selection of the words under it. */
const SLOP = 10;
/** What a wheel's step is worth where it counts lines, not pixels. */
const LINE = 16;
/** How tall its fade is (px, discussions.css): over fewer messages than that it would lie on what stands under them. */
const FADE = 72;

export function ReadingDock(props: { question: string | null; gutter: number; scroller: () => HTMLElement | undefined; onQuestion: () => void }): JSX.Element {
  let pill: HTMLButtonElement | undefined;
  // Whether the messages have the height it covers. A phone's keys with a queued message or a note over the box leave them
  // 24px, and the question and its fade then washed out the composer's top. Told before the frame is drawn; with the room
  // back it waits out the keys' slide, the composer still on its way down over where it will stand.
  const [roomy, setRoomy] = createSignal(true, { ownedWrite: true });
  onSettled(() => {
    const el = props.scroller();
    if (!el || typeof ResizeObserver !== "function") return;
    let back: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => {
      clearTimeout(back);
      // Out of the page (a thread kept out of sight), it has no height to tell.
      if (!el.offsetHeight) return;
      if (el.offsetHeight < FADE) setRoomy(false);
      else back = setTimeout(() => setRoomy(true), SLIDE_MS);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      clearTimeout(back);
    };
  });
  const question = () => (roomy() ? props.question : null);
  createEffect(
    () => !!question(),
    (docked) => {
      const el = docked ? props.scroller() : undefined;
      if (!el) return;
      let from: { x: number; y: number } | null = null;
      const press = (e: PointerEvent) => void (from = { x: e.clientX, y: e.clientY });
      const tap = (e: MouseEvent) => {
        const at = from;
        from = null;
        // A press of the keyboard or a screen reader has no place on the screen.
        if (!pill || e.detail === 0) return;
        // Words selected up to where it stands: the click that ends the drag is none of its own.
        if (!at || Math.hypot(e.clientX - at.x, e.clientY - at.y) > SLOP) return;
        const r = pill.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top - REACH || e.clientY > r.bottom + REACH) return;
        e.preventDefault();
        e.stopPropagation();
        props.onQuestion();
      };
      el.addEventListener("pointerdown", press, true);
      el.addEventListener("click", tap, true);
      return () => {
        el.removeEventListener("pointerdown", press, true);
        el.removeEventListener("click", tap, true);
      };
    },
  );
  const wheel = (e: WheelEvent) => {
    const el = props.scroller();
    if (!el || e.ctrlKey || !e.deltaY) return;
    // Told to the messages as the reader's own, as one over them is (follow.ts), then scrolled as it would have.
    el.dispatchEvent(new WheelEvent("wheel", { deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, bubbles: true }));
    el.scrollTop += e.deltaMode === 1 ? e.deltaY * LINE : e.deltaMode === 2 ? e.deltaY * el.clientHeight : e.deltaY;
  };
  return (
    <div class="rdk" data-on={question() ? "" : undefined} style={{ "--rdk-e": `${props.gutter}px` }}>
      <div class="rdk-in">
        <Show when={question()}>
          {(q) => (
            <button type="button" ref={(el) => (pill = el)} class="rdk-q" aria-label={t("thread.scrub.answering", { question: q().replace(/[.?!…]+$/, "") })} title={q()} onWheel={wheel} onClick={() => props.onQuestion()}>
              <span class="rdk-t">{q()}</span>
            </button>
          )}
        </Show>
      </div>
    </div>
  );
}
