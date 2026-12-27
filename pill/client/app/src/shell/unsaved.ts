// What a reload would throw away: words typed into a field since it took
// focus, unless the page keeps them itself (`data-kept`: the composer's
// draft and an ask's answer, `drafts.ts`); a part marked `data-unsaved`
// (a hub move under way, or the wiki editor with a picture uploading or an
// edit not saved); or a hold a screen took (`holdReload`). The hub's
// update reloads the page by itself only when there is none of these; else
// the "Update ready" banner waits for the person.

/**
 * What a reload would throw away: a file or a message still on its way out, which ends by itself; a message that could
 * not be sent, which waits for the person (Retry, Edit, Cancel); or words and edits not saved.
 */
export type Unsaved = "sending" | "unsent" | "edit";

const holds = new Map<symbol, () => Unsaved>();

/** Something on screen a reload would lose: held until the returned function is called. `what` is asked each time. */
export function holdReload(what: () => Unsaved = () => "edit"): () => void {
  const key = Symbol("unsaved");
  holds.set(key, what);
  return () => void holds.delete(key);
}

/** Inputs whose words a person types; a search, a checkbox or a picker is not worth keeping a page for. */
const TYPED = new Set(["text", "email", "url", "tel", "number", "password"]);

/** The field an event is on, if it is one a person types into. */
function fieldOf(target: EventTarget | null): HTMLElement | null {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return null;
  if (target instanceof HTMLTextAreaElement) return target;
  if (target instanceof HTMLInputElement) return TYPED.has(target.type) ? target : null;
  if (target.isContentEditable) return target.closest<HTMLElement>("[contenteditable]:not([contenteditable=false])") ?? target;
  return null;
}

const valueOf = (el: HTMLElement): string => (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.value : (el.textContent ?? ""));
const defaultOf = (el: HTMLElement): string => (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.defaultValue : "");

/** Each field's words when it first took focus or was typed in, and the fields typed in since. */
const before = new WeakMap<HTMLElement, string>();
const typed = new Set<HTMLElement>();

if (typeof document !== "undefined") {
  document.addEventListener(
    "focusin",
    (e) => {
      const el = fieldOf(e.target);
      if (el && !before.has(el)) before.set(el, valueOf(el));
    },
    true,
  );
  document.addEventListener(
    "input",
    (e) => {
      const el = fieldOf(e.target);
      if (!el) return;
      if (!before.has(el)) before.set(el, defaultOf(el));
      typed.add(el);
    },
    true,
  );
}

/** Whether a reload now would lose something. */
export function unsaved(): boolean {
  return holds.size > 0 || editing();
}

/** What a reload now would lose: none, one kind, or several. */
export function unsavedKinds(): ReadonlySet<Unsaved> {
  const kinds = new Set([...holds.values()].map((what) => what()));
  if (editing()) kinds.add("edit");
  return kinds;
}

/** Words typed into a field of the page and not kept, or a part of it that says so. */
function editing(): boolean {
  if (typeof document === "undefined") return false;
  if (document.querySelector("[data-unsaved]")) return true;
  for (const el of typed) {
    // Gone from the page (saved and closed, or thrown away): nothing to keep.
    if (!el.isConnected) {
      typed.delete(el);
      continue;
    }
    if (el.closest("[data-kept]")) continue;
    if (valueOf(el) !== (before.get(el) ?? "")) return true;
  }
  return false;
}
