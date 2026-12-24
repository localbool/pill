// A finger's press on a row that opens a screen (the phone's list): the row is lit while it is pressed and as the list it
// is on goes, by a mark of the app's own (`data-press`, transitions.css). `:active` cannot be leaned on: a touch engine
// says it late, or never on a row that can also be dragged. Held back a moment, so a scroll begun on a row never flashes it.

/** How long (ms) a finger rests on a row before it is lit. */
export const PRESS_WAIT_MS = 70;
/** How long (ms) it stays lit past the release: until the push has covered the list. */
export const PRESS_KEEP_MS = 420;
/** How far (px) a finger moves before it is a scroll or a swipe, no press. */
const SLOP_PX = 10;
const ROWS = ".app.r27.phn > .col .row";

/** Lights the rows pressed in `doc`; the returned function stops it and puts out what is lit. */
export function startPressTint(doc: Document = document): () => void {
  let held: { id: number; x: number; y: number; row: HTMLElement; timer: ReturnType<typeof setTimeout> } | null = null;
  /** The rows let go of and still lit, each with what puts it out. */
  const fading = new Map<HTMLElement, ReturnType<typeof setTimeout>>();
  const light = (row: HTMLElement): void => {
    clearTimeout(fading.get(row));
    fading.delete(row);
    row.dataset.press = "";
  };
  const out = (row: HTMLElement): void => {
    clearTimeout(fading.get(row));
    fading.delete(row);
    delete row.dataset.press;
  };
  const drop = (): void => {
    if (!held) return;
    clearTimeout(held.timer);
    out(held.row);
    held = null;
  };
  const down = (e: PointerEvent): void => {
    drop();
    if (e.pointerType === "mouse" || !e.isPrimary) return;
    const row = (e.target as Element | null)?.closest?.<HTMLElement>(ROWS);
    // A row swiped open keeps its touch for its tray (`shell/swipe.ts`).
    if (!row || row.closest("[data-sw]")) return;
    held = { id: e.pointerId, x: e.clientX, y: e.clientY, row, timer: setTimeout(() => light(row), PRESS_WAIT_MS) };
  };
  const move = (e: PointerEvent): void => {
    if (held?.id === e.pointerId && Math.hypot(e.clientX - held.x, e.clientY - held.y) > SLOP_PX) drop();
  };
  const up = (e: PointerEvent): void => {
    if (held?.id !== e.pointerId) return;
    const { row, timer } = held;
    clearTimeout(timer);
    held = null;
    light(row);
    fading.set(row, setTimeout(() => out(row), PRESS_KEEP_MS));
  };
  const heard = { pointerdown: down, pointermove: move, pointerup: up, pointercancel: drop };
  const opts = { capture: true, passive: true };
  for (const [type, fn] of Object.entries(heard)) doc.addEventListener(type, fn as EventListener, opts);
  return () => {
    for (const [type, fn] of Object.entries(heard)) doc.removeEventListener(type, fn as EventListener, opts);
    drop();
    for (const row of [...fading.keys()]) out(row);
  };
}
