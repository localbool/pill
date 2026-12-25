// The focus given back as what was opened over the screen closes (a file from a composer's chip, Review, a sheet). A
// field is the one opener that costs something to give it to: on a finger's screen its focus raises the software
// keyboard over the words, the member having put it away or not, so there it is left alone unless a keyboard opened it
// (as a quote's popover leaves it, `quoteDone` in thread/RichEditor.tsx). Anywhere else it takes the focus with its
// caret where it stood, said here rather than left to the browser: Safari was seen to start the words at their first
// letter (#66306); Chrome puts the caret back itself.

import { isTouchOnlyPointer } from "../thread/composerKeys";

/** What had the focus as something opened over it. */
export interface FocusSpot {
  el: HTMLElement;
  /** An editor's selection, kept live as its words change under what is open. A plain field keeps its own. */
  caret: { range: Range; backward: boolean } | null;
  /** Opened by a key, so a keyboard is at hand. */
  byKey: boolean;
}

// Whether the last thing pressed was a key. One a software keyboard composes (229) says nothing of a real one.
let keyLast = false;
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("keydown", (e) => (e.isComposing || e.keyCode === 229 ? undefined : (keyLast = true)), true);
  window.addEventListener("pointerdown", () => (keyLast = false), true);
}
/** Whether what opens now is opened by a key, not a press. */
export const openedByKey = (): boolean => keyLast;

const TYPED = "textarea, input:not([type=checkbox], [type=radio], [type=range], [type=button], [type=submit], [type=reset], [type=color], [type=file])";
const isField = (el: HTMLElement): boolean => el.isContentEditable === true || (typeof el.matches === "function" && el.matches(TYPED));

/** Whether focusing `el` would raise the software keyboard: a field, on a screen whose only pointer is a finger. */
export const raisesKeyboard = (el: HTMLElement, byKey = keyLast): boolean => !byKey && isField(el) && isTouchOnlyPointer();

/** `el` (what has the focus) as it stands now, to give the focus back to later. */
export function focusSpot(el: HTMLElement | null): FocusSpot | null {
  if (!el) return null;
  const sel = el.isContentEditable === true ? el.ownerDocument.getSelection() : null;
  let caret: FocusSpot["caret"] = null;
  if (sel?.rangeCount && el.contains(sel.anchorNode) && el.contains(sel.focusNode)) {
    const range = sel.getRangeAt(0).cloneRange();
    caret = { range, backward: !range.collapsed && sel.anchorNode === range.endContainer && sel.anchorOffset === range.endOffset };
  }
  return { el, caret, byKey: keyLast };
}

/** The focus back where it was, its caret with it; never where that would raise the software keyboard. */
export function giveFocusBack(spot: FocusSpot | null): void {
  if (!spot || !spot.el.isConnected || spot.el.closest("[inert]") || raisesKeyboard(spot.el, spot.byKey)) return;
  const { el, caret } = spot;
  el.focus({ preventScroll: true });
  if (!caret || !el.contains(caret.range.commonAncestorContainer)) return;
  const { startContainer, startOffset, endContainer, endOffset } = caret.range;
  const sel = el.ownerDocument.getSelection();
  if (caret.backward) sel?.setBaseAndExtent(endContainer, endOffset, startContainer, startOffset);
  else sel?.setBaseAndExtent(startContainer, startOffset, endContainer, endOffset);
}
