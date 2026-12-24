// Whose an Escape is while a recording goes: the composer's bar (`VoiceComposerBar`) and an inline mic
// (`VoiceButton`, Deliverable Notes) both ask this one guard, so a menu, a popover or a dialog over either closes first.

/** What an Escape from inside of is that overlay's: a popover, a menu, a list, a dialog (an alert, a modal, a native one). */
export const OVERLAY = '[role="dialog"], [role="alertdialog"], dialog[open], [aria-modal="true"], [role="menu"], [role="listbox"], [data-slot="popover-content"], .upop, [popover]';

/**
 * What the app says beside everything (the toasts' host, `TOAST_HOST` in kit/Toast.tsx, and the announcer): never over
 * the bar, only Escape's from inside it. Named here, not imported: the bar stays free of the toast module's load.
 */
export const BESIDE = ".u-toasts, [data-announcer]";

/**
 * Whether this Escape is the recording's (`bar`: the composer's bar, or an inline mic): from inside it, always; from
 * anywhere else (the focus slipped to the page, the sheet, full screen), unless it came from inside an
 * overlay over it, or one such is open (its trigger may keep the focus): a menu, a popover or a dialog over it closes
 * first. Over it: not one it stands in, and, where it stands in one (a sheet), opened after it (drawn later, so on top: a
 * menu of the sheet's, a popover), never one under it (the scrim a sheet stands on, the page it opened over). A
 * toast is never over it either: Escape from inside a toast is the toast's, from anywhere else the recording's. Nor is
 * what has closed and is only seen leaving (a menu fading, a window's picture, kit/motion.ts: each inert).
 */
export function escapeIsBars(bar: HTMLElement, at: Element | null): boolean {
  if (at && bar.contains(at)) return true;
  const home = bar.parentElement?.closest(OVERLAY) ?? null;
  const over = (el: Element) => !el.contains(bar) && !el.closest("[inert]") && (!home || !!(home.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));
  const from = at?.closest(OVERLAY);
  if (from && over(from)) return false;
  for (const el of document.querySelectorAll(OVERLAY)) if (over(el) && !el.matches(BESIDE) && el.getClientRects().length > 0) return false;
  return true;
}
