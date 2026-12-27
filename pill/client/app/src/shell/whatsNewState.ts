// What this page runs and what it ran before, for What's New (`WhatsNew.tsx`, fetched after the first screen), and what
// counts as a window open over the page. Read as the app starts: the version before an update's reload is taken once and
// cleared, so it is taken here and never by whichever screen comes first.

import { isTypingActive } from "./typing";
import { normalizeVersion, stampUpdatedFrom, takeUpdatedFrom } from "./whatsNewLogic";

/** The app version this bundle was built as (`vite.config.ts`), or empty. */
declare const __PILL_APP_VERSION__: string;
const builtAs = typeof __PILL_APP_VERSION__ === "string" ? __PILL_APP_VERSION__ : "";

/** The version this page ran before an update reloaded it: read once, as the app starts, and cleared. */
export const updatedFrom = takeUpdatedFrom();

/** What this page runs: the version it was built as, else the first the hub said it runs. */
let running: string | null = normalizeVersion(builtAs);
export const runningNow = (): string | null => running;
/** Said just before a reload into a newer app (`Update.tsx`, `Updating.tsx`): the page that comes back knows it updated. */
export function stampReload(): void {
  stampUpdatedFrom(running);
}

/**
 * What this page runs, where the build does not say: the first version the hub says it runs, or one the tests give (a
 * demo hub that never looked for a release), so the reload's handoff can be read. The first said is kept.
 */
export function assumeRunning(version: string): void {
  running ??= normalizeVersion(version);
}

/** A window open over the page: a sheet, a confirm, a dialog (`WhatsNew.tsx`, `Update.tsx`, `thread/Composer.tsx`). */
export const MODAL = '[aria-modal="true"], [role="dialog"], [role="alertdialog"], dialog[open]';

const shownNow = (el: Element): boolean => (el instanceof HTMLElement ? (el.checkVisibility?.() ?? el.getClientRects().length > 0) : true);

/**
 * The member's hand on the page (Review 2, R-1): a pointer held down (a press, a drag, a scroll by touch) and the
 * moment after the last press or key. A sheet never comes up under a finger or a key mid-press, where the press would
 * land on it. A press held past `PRESS_MOST` no longer holds (a release the page never heard, outside the window).
 */
export const INPUT_QUIET_MS = 1_000;
const PRESS_MOST = 30_000;
const pressed = new Map<number, number>();
const released = new Set<() => void>();
let lastInput = -Infinity;
function inputDown(e: Event): void {
  lastInput = Date.now();
  if (e.type === "pointerdown") pressed.set((e as PointerEvent).pointerId ?? 0, lastInput);
}
function inputUp(e: Event): void {
  pressed.delete((e as PointerEvent).pointerId ?? 0);
  lastInput = Date.now();
  for (const fn of released) fn();
}
if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
  for (const t of ["pointerdown", "keydown"]) document.addEventListener(t, inputDown, { capture: true, passive: true });
  for (const t of ["pointerup", "pointercancel"]) document.addEventListener(t, inputUp, { capture: true, passive: true });
}
export function onInputReleased(fn: () => void): () => void {
  released.add(fn);
  return () => void released.delete(fn);
}
function pressing(now = Date.now()): boolean {
  for (const [id, at] of pressed) if (now - at > PRESS_MOST) pressed.delete(id);
  return pressed.size > 0 || now - lastInput < INPUT_QUIET_MS;
}

/**
 * Why an automatic update sheet may not come up by itself now, or null: a sheet or confirm open, the member typing
 * (a field with the focus, or the phone's keyboard up), or pressing (a pointer down, or a press or key a moment ago).
 * Waited out, never dropped.
 */
export function whatsNewHeld(): "sheet" | "typing" | "pressing" | null {
  if (typeof document === "undefined") return null;
  if ([...document.querySelectorAll(MODAL)].some(shownNow)) return "sheet";
  if (isTypingActive(document) || document.documentElement.hasAttribute("data-u-kb")) return "typing";
  if (pressing()) return "pressing";
  return null;
}
