// Whether the member is typing: the one reading the shell's keys and its holds share (the sidebar's Cmd/Ctrl+\,
// a reload by itself in `Update.tsx`, What's New coming up by itself in `WhatsNew.tsx`, a toast's Undo in
// `kit/Toast.tsx`, the PDF view's and editor's keys in `PdfAdapter.tsx` and `pdfEditController.ts`, the picture's in
// `ImageAdapter.tsx`, the player's in `MediaAdapter.tsx`, the sheet's in `SpreadsheetEditor.tsx`), so none drifts from
// the rest. What a caller reads differently it says (`TypingOptions`).

import { deepActive } from "./navKeys";

/** Inputs whose words a person types (as `unsaved.ts` reads them, plus `search`). */
export const TYPED_INPUT_TYPES: ReadonlySet<string> = new Set(["text", "search", "email", "url", "tel", "number", "password"]);

/** Any field, whatever its type or state, and anything inside editable words. */
const ANY_FIELD = "input, textarea, select, [contenteditable='true'], [contenteditable='']";

export interface TypingOptions {
  /** A `<select>` (not a disabled one) counts too: it takes letters to find an option, and keeps its own keys. */
  includeSelect?: boolean;
  /**
   * Any field with the keys counts, not only one that takes words now: a checkbox, a radio, a `<select>`, a read-only
   * field, untouched words that took the focus on their own, anything inside editable words. For keys that act
   * on a document under it (the PDF editor's Delete, Undo, one letter per tool; `ImageAdapter.tsx`'s Space to pan,
   * `MediaAdapter.tsx`'s player keys, `SpreadsheetEditor.tsx`'s copy, cut and paste). Read alone: a `role="textbox"`
   * that is no field does not count, and `includeSelect` adds nothing.
   */
  anyField?: boolean;
}

/**
 * Whether `el` (an element, or an event's target as it comes) is a field the person types into: the keyboard, and what
 * an input method holds, are its. Words that took the focus on their own and are still untouched (`data-autofocused`,
 * thread/Composer.tsx: Home's or a new discussion's) are no one's typing yet. A box, a button, a slider or a
 * `<select>` takes no words. `opts` widens it.
 */
export function typingIn(el: EventTarget | null | undefined, opts: TypingOptions = {}): boolean {
  // The window or the document, as a target, has no `closest`: no field.
  if (opts.anyField) return !!(el as Partial<Element> | null | undefined)?.closest?.(ANY_FIELD);
  if (!el || typeof HTMLElement === "undefined" || !(el instanceof HTMLElement) || el === el.ownerDocument?.body) return false;
  if (el.closest?.("[data-autofocused]")) return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  if (el instanceof HTMLInputElement) return TYPED_INPUT_TYPES.has(el.type) && !el.readOnly && !el.disabled;
  if (opts.includeSelect && el instanceof HTMLSelectElement) return !el.disabled;
  return !!el.isContentEditable || el.getAttribute?.("role") === "textbox";
}

/** Whether the focus, read through open shadow roots (`deepActive`), is in a field the person types into (`typingIn`). */
export function isTypingActive(doc: { activeElement?: Element | null } | undefined = typeof document === "undefined" ? undefined : document, opts?: TypingOptions): boolean {
  return !!doc && typingIn(deepActive(doc), opts);
}
