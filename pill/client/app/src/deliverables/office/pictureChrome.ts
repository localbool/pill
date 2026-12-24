// Where a picked picture's own chrome stands on Docs' paper (DocumentEditor.tsx): plain geometry on boxes in screen
// pixels, so it is checked with no page. Its tools (Alt text, Delete; while its corner is dragged, its size) stand on
// the picture and its Alt text panel beside it, so neither ever covers the words round it: a picture's row holds
// pictures alone (`.dlv-doc-pics`), so the room beside one is free.

export interface EdgeBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** How far inside the picture its tools stand. */
export const TOOLS_INSET = 8;

/**
 * `in`: inside the picture's top corner, at its start. `after` / `before`: beside it (past its end, before its start),
 * for one too small to hold them. `over`: across it, where it is that small and has no room either side.
 */
export type ToolsPlace = "in" | "after" | "before" | "over";

/**
 * The bottom corner a picture is dragged by, and what a pixel of the pointer adds to its width: the side its paragraph
 * leaves it free to grow to, as it is really drawn (`textAlign`, `rtl` as computed), so the corner stays under the
 * pointer. Held at the left it grows to the right; held at the right (right aligned, or right to left) to the left;
 * centred, both sides move, two pixels for one.
 */
export function dragCorner(textAlign: string, rtl: boolean): { side: "left" | "right"; by: number } {
  if (textAlign === "center") return rtl ? { side: "left", by: -2 } : { side: "right", by: 2 };
  const heldRight = textAlign === "right" || (textAlign === "end" ? !rtl : textAlign !== "left" && rtl);
  return heldRight ? { side: "left", by: -1 } : { side: "right", by: 1 };
}

/**
 * Where the tools (`tools`, their size) stand on a picture drawn at `pic`, in the page's own `room`. `corner`: the side
 * its resize corner is on, and `reach` how far into the picture that takes a press, so the two never share one; `gap`:
 * how far beside it they stand.
 */
export function pictureToolsPlace(pic: EdgeBox, tools: { width: number; height: number }, room: { left: number; right: number }, o: { rtl: boolean; corner: "left" | "right"; reach: number; gap: number }): ToolsPlace {
  const w = pic.right - pic.left;
  const h = pic.bottom - pic.top;
  const holds = w >= tools.width + 2 * TOOLS_INSET && h >= tools.height + 2 * TOOLS_INSET;
  const across = (o.corner === "left") === o.rtl;
  const apart = (across && w >= tools.width + TOOLS_INSET + o.reach) || h >= tools.height + TOOLS_INSET + o.reach;
  if (holds && apart) return "in";
  const need = tools.width + o.gap;
  const right = room.right - pic.right >= need;
  const left = pic.left - room.left >= need;
  if (o.rtl ? left : right) return "after";
  if (o.rtl ? right : left) return "before";
  return "over";
}

/** How far a box is moved along its line to stand inside `room` (screen pixels): 0 where it already does. */
export function shiftInside(box: { left: number; right: number }, room: { left: number; right: number }): number {
  if (box.right - box.left > room.right - room.left || box.left < room.left) return room.left - box.left;
  return box.right > room.right ? room.right - box.right : 0;
}

/**
 * The Alt text panel's width (`least`: its two buttons and a few words a line; `easy`: comfortable to write in), its room
 * from the picture, and how clear of the page's own edge it ends inside it.
 */
export const ALT_PANEL = { least: 184, easy: 240, most: 320, gap: 16, edge: 12 } as const;
/** The ring round a picked picture (2px, outside it): a panel beside the picture starts level with the ring. */
const RING = 2;

/** Where the Alt text panel stands (screen pixels), and how: beside the picture, inside it, or under it. */
export interface AltPlace {
  place: "after" | "before" | "in" | "under";
  left: number;
  top: number;
  width: number;
}

/**
 * The Alt text panel (`height` tall as it opens) beside the picture it describes, so the picture is in sight while it is
 * described: past its end, else before its start, inside the page (`page`) where that is wide enough, else out over the
 * ground (`shown`, what the surface shows of the page), else narrow in the margin there is: a tablet's page has no ground
 * beside it, and a panel on the picture hid most of what was being described. With no room either side, inside the
 * picture where its tools were, as one the whole width of a tablet's page leaves it; under it, a small picture on a
 * narrow page. Level with the picture's top, or with the top of what is shown of a tall one.
 */
export function altPanelPlace(pic: EdgeBox, height: number, page: { left: number; right: number }, shown: EdgeBox, rtl: boolean): AltPlace {
  const { least, easy, most, gap, edge } = ALT_PANEL;
  const level = (inset: number) => {
    const top = pic.top + inset;
    return top >= shown.top ? top : Math.max(top, Math.min(shown.top, pic.bottom - inset - height));
  };
  const side = (right: boolean): AltPlace | null => {
    const from = right ? pic.right + gap : pic.left - gap;
    const all = right ? shown.right - from : from - shown.left;
    const inPage = Math.min(all, right ? page.right - edge - from : from - (page.left + edge));
    // Out over the page's edge only for its full width: a few pixels past it is no gain, and looks like a slip.
    const width = Math.min(most, inPage >= easy || (inPage >= least && all < most) ? inPage : all);
    return width < least ? null : { place: right !== rtl ? "after" : "before", left: right ? from : from - width, top: level(-RING), width };
  };
  const beside = side(!rtl) ?? side(rtl);
  if (beside) return beside;
  const w = pic.right - pic.left;
  if (w >= least + 2 * TOOLS_INSET && pic.bottom - pic.top >= height + 2 * TOOLS_INSET) {
    const width = Math.min(most, w - 2 * TOOLS_INSET);
    return { place: "in", left: rtl ? pic.right - TOOLS_INSET - width : pic.left + TOOLS_INSET, top: level(TOOLS_INSET), width };
  }
  const width = Math.min(most, shown.right - shown.left);
  const left = rtl ? pic.right - width : pic.left;
  return { place: "under", left: left + shiftInside({ left, right: left + width }, shown), top: pic.bottom + edge, width };
}
