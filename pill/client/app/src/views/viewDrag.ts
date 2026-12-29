// A View (or a pin) dragged out of a list of them, as the reference a composer, a comment, a project or Home takes. A
// true View and a pinned Deliverable are named by the row itself; a pinned Wiki doc by its doc, as the Wiki names it.

import type { PendingRef } from "../attach/format";
import { armedDragProps, clearOwnDrag, markOwnDrag, pointerRefDrag, putRef, setDragChip } from "../attach/drag";
import { viewRefOffered } from "../attach/viewRef";
import { phone } from "../route";
import { isWikiPin, titleOf, type ViewRow } from "./model";

/** What a row dragged among a sidebar's carries beside its reference: its id. */
export const VIEW_DRAG = "application/x-pill-view";

/** What a row is dragged as; none for a View on a hub that takes no reference to one (it is still put in order). */
export function refOfView(v: Pick<ViewRow, "id" | "title" | "deliverable" | "wiki_page">): PendingRef | null {
  if (isWikiPin(v)) return { kind: "wiki", id: v.wiki_page!, title: titleOf(v) };
  return viewRefOffered() ? { kind: "view", id: v.id, title: titleOf(v) } : null;
}

/** A row's own drag has started (`dragstart`): its reference where it has one, its id for its list's order. */
export function startViewDrag(e: DragEvent, v: Pick<ViewRow, "id" | "title" | "deliverable" | "wiki_page">): void {
  if (!e.dataTransfer) return;
  const ref = refOfView(v);
  if (ref) putRef(e, ref);
  else markOwnDrag(null);
  e.dataTransfer.setData(VIEW_DRAG, v.id);
  e.dataTransfer.effectAllowed = ref ? "all" : "move";
  setDragChip(e, ref);
  if (ref) document.documentElement.dataset.dragging = "ref";
}

/** A row's own drag is over, wherever it was let go. */
export function endViewDrag(): void {
  delete document.documentElement.dataset.dragging;
  clearOwnDrag();
}

/**
 * The open View's name as what its reference is dragged by, a mouse's and a finger's alike: only on a plain press with
 * nothing selected (`armedDragProps`), so its words are still selected and its own switcher still opens. Not on a phone:
 * the View is all its screen shows, with nowhere to drop it.
 */
export function dragViewTitle(el: HTMLElement, view: () => ViewRow): void {
  const refNow = () => (phone() ? null : refOfView(view()));
  // Asked only of a drag that has a reference (`dragstart`, below).
  const armed = armedDragProps(() => refNow()!);
  el.addEventListener("pointerdown", (e) => {
    if (refNow()) armed.onPointerDown(e);
  });
  el.addEventListener("pointerup", armed.onPointerUp);
  el.addEventListener("pointercancel", armed.onPointerCancel);
  el.addEventListener("dragstart", (e) => {
    if (!el.draggable) return;
    const ref = refNow();
    if (!ref) {
      // The hub stopped taking a View between the press and the drag: nothing is dragged.
      e.preventDefault();
      el.draggable = false;
      return;
    }
    armed.onDragStart(e);
    setDragChip(e, ref);
  });
  el.addEventListener("dragend", armed.onDragEnd);
  // Where the browser starts no drag of its own (iPadOS); a mouse's press that is not armed selects words.
  pointerRefDrag(el, { ref: refNow, off: (e) => phone() || (e.pointerType === "mouse" && !el.draggable) });
}
