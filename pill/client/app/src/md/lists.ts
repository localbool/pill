// An ordered list's number gutter, sized by its longest number: the boards give every list a fixed 16px gutter, which
// holds "9." but not "150." (its marker ran out past the text's edge, to the screen's) or "1000.".

/** How many digits a list's longest number has: `start` is its first number, `count` its items. */
export function olDigits(start: number, count: number, reversed = false): number {
  const first = Number.isFinite(start) ? Math.trunc(start) : 1;
  const n = Math.max(0, count);
  const last = reversed ? first - n + 1 : first + n - 1;
  const most = Math.max(Math.abs(first), Math.abs(last));
  return String(most).length + (Math.min(first, last) < 0 ? 1 : 0);
}

/** Below this many digits the boards' own gutter holds the number. */
const WIDE = 3;

/**
 * Each ordered list under `root` whose numbers run to three digits or more gets `--ol-d` (its longest number's
 * digits) and `data-ol-wide`, for the gutter to fit it (`design/app.css`); one that shrank back loses both.
 */
export function markLists(root: HTMLElement): void {
  for (const ol of root.querySelectorAll<HTMLOListElement>("ol")) {
    const items = ol.querySelectorAll(":scope > li").length;
    const startAttr = ol.getAttribute("start");
    const reversed = ol.hasAttribute("reversed");
    const start = startAttr !== null && startAttr.trim() !== "" ? Number(startAttr) : reversed ? items : 1;
    const d = olDigits(start, items, reversed);
    if (d >= WIDE) {
      if (ol.style.getPropertyValue("--ol-d") !== String(d)) ol.style.setProperty("--ol-d", String(d));
      if (!ol.hasAttribute("data-ol-wide")) ol.setAttribute("data-ol-wide", "");
    } else if (ol.hasAttribute("data-ol-wide")) {
      ol.style.removeProperty("--ol-d");
      ol.removeAttribute("data-ol-wide");
    }
  }
}
