// Where the member's focus is theirs, for a composer that takes the focus on its own (a new discussion, a thread with
// nothing in it yet). It tries for a moment as its field comes, and may be told to try only later (the thread read
// in). A field, a dialog or a menu the member went into meanwhile (`TAKES_KEYS` in Composer.tsx: a row renamed in the
// sidebar, Search) is theirs, and so is what an inline rename gave the focus back to as it ended (the renamed row, the
// thread's title), begun before the composer was drawn or after: neither is a page to take the focus from.

type Doc = Pick<Document, "addEventListener" | "removeEventListener">;

// An object, not `true`: Node's EventTarget (the unit tests) takes a bare `true` to add, but not to remove.
const CAPTURE: AddEventListenerOptions = { capture: true };

/**
 * Watches, from now, for the focus going into something that takes keys of its own (`takesKeys`, a selector) outside
 * what is the composer's own (`own`). `taken` says whether it has; it is watched no more once it has, or once stopped.
 */
export function watchKeysTaken(doc: Doc, takesKeys: string, own: (el: Element) => boolean): { taken: () => boolean; stop: () => void } {
  let taken = false;
  let on = true;
  const stop = () => {
    if (!on) return;
    on = false;
    doc.removeEventListener("focusin", seen, CAPTURE);
  };
  function seen(e: Event) {
    const el = e.target as Element | null;
    if (!el || typeof el.closest !== "function" || own(el) || !el.closest(takesKeys)) return;
    taken = true;
    stop();
  }
  doc.addEventListener("focusin", seen, CAPTURE);
  return { taken: () => taken, stop };
}

let given: Element | null = null;
let following = false;

/** Keys that are only held with another (or a lock): pressed by themselves, half a chord, never yet a key of their own. */
export const MODIFIERS: ReadonlySet<string> = new Set(["Meta", "Control", "Alt", "Shift", "AltGraph", "CapsLock", "Fn", "OS", "Hyper", "Super"]);

/**
 * Gives the focus back to what opened a field once the field ends by a key (an inline rename's Enter or Escape: the
 * renamed row, the thread's title), and remembers it as the member's: a composer drawn to take the focus on its own,
 * however late, leaves it there (`focusGivenBack`). Forgotten as the focus moves on to something else, at any press,
 * or at a key pressed on it (Enter on the row opens its thread: that composer may take the focus); the focus coming
 * back to it (the window again) keeps it. The key that ended the field is the field's own, pressed before it gave back.
 */
export function giveFocusBack(el: HTMLElement | null | undefined): void {
  if (!el) return;
  const doc = el.ownerDocument;
  if (!following) {
    following = true;
    const forget = (e: Event) => {
      if (e.type === "pointerdown" || e.target !== given) given = null;
    };
    const key = (e: Event) => {
      if (e.target === given && !MODIFIERS.has((e as KeyboardEvent).key)) given = null;
    };
    doc.addEventListener("focusin", forget, CAPTURE);
    doc.addEventListener("pointerdown", forget, CAPTURE);
    doc.addEventListener("keydown", key, CAPTURE);
  }
  el.focus();
  given = doc.activeElement === el ? el : null;
}

/** Whether `active` holds the focus a field gave back to it on its own (`giveFocusBack`). */
export function focusGivenBack(active: Element | null): boolean {
  return !!active && active === given;
}
