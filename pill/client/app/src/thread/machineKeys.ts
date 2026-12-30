// Every key the machine's while a person drives a cloud sandbox's screen: none of Pill's shortcuts fires, nor any other
// listener of the page's. Some of those listen on the window in the capture phase, and the first told there is the first
// that asked, so this one asks as the page loads (`sessionStore.ts`, which the chrome reads from the start) and hears
// nothing until a screen holds the keys.

type Hears = (e: KeyboardEvent) => void;
let holder: { el: Element; hears: Hears } | null = null;

const first = (e: Event) => {
  if (!holder || !(e.target instanceof Node) || !holder.el.contains(e.target)) return;
  e.stopImmediatePropagation();
  holder.hears(e as KeyboardEvent);
};
if (typeof window !== "undefined") for (const type of ["keydown", "keypress", "keyup"]) window.addEventListener(type, first, true);

/** Every key pressed inside `el` is told to `hears` and to nothing else on the page, until it is let go. */
export function holdKeys(el: Element, hears: Hears): () => void {
  const mine = { el, hears };
  holder = mine;
  return () => {
    if (holder === mine) holder = null;
  };
}
