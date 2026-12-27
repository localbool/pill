// A page scrolled away from its top holds still as a toast that stays comes, grows or goes (`syncToastRoot`,
// kit/Toast.tsx). The space such a toast is given stands over the page's first rows (design/toast-clear.css): at the top
// it eases in and the rows go down with it. Scrolled past, it is out of sight, and what is being read would slide by as
// much, under the pointer. So there it is given at once and the scroller goes by the same amount before the frame is
// drawn. Not left to the browser's scroll anchoring: Chrome's lets go when a padding over the anchor changes, and
// WebKit has none (chat/chatScroll.ts).

/**
 * What each page gives the space on, by its padding or its margin (design/toast-clear.css). Not the phone's lists, its
 * Inbox, nor Inbox History: what moves there stands outside the scroller, and has to move.
 */
const SPACED = ".home-th>.home-msgs,.main.pjo>.pj-gl,.main.akn>.mh+:not(.sy-off),.main.akn>.sy-off+*,.main.us-main .u-page>.u-body>.u-col";

const spaceOver = (el: Element): number => {
  const s = getComputedStyle(el);
  return (parseFloat(s.paddingTop) || 0) + (parseFloat(s.marginTop) || 0);
};

/** What `el` is scrolled in, itself or a box around it up to the frame; null with none of them scrolled. */
function scrolledIn(el: Element): Element | null {
  for (let e: Element | null = el; e && !e.classList.contains("app"); e = e.parentElement) if (e.scrollTop > 0) return e;
  return null;
}

/**
 * Called before the page's marks change; what it returns, right after, in the same task. A page at its top is not
 * touched. Taken away from one scrolled by less than the space, it ends at its top.
 */
export function holdScrolled(): () => void {
  const held: { el: HTMLElement; box: Element; top: number; space: number }[] = [];
  for (const el of document.querySelectorAll<HTMLElement>(SPACED)) {
    const box = scrolledIn(el);
    if (box) held.push({ el, box, top: box.scrollTop, space: spaceOver(el) });
  }
  for (const h of held) h.el.style.setProperty("transition", "none");
  return () => {
    // Reading each takes the new space with no transition, so none starts once its own is given back. The offset is set
    // from where it was, never added to: one at the page's end has been pulled in by the browser already.
    const moved = held.map((h) => spaceOver(h.el) - h.space);
    held.forEach((h, i) => {
      if (moved[i]) h.box.scrollTop = Math.max(0, h.top + moved[i]!);
      h.el.style.removeProperty("transition");
    });
  };
}
