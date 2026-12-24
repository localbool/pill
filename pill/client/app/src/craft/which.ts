// Whether capsules are on: their moments, a capsule as a project's icon, and no Pill Pals. The hub says so
// (`feat:capsules`, features.ts); where it does not, the app is as it was, to the pixel. A leaf that knows no engine
// and needs no window: the app tells it whom to ask.

import { createSignal } from "solid-js";

const KEY = "pill.capsules";
/** A build made for a review: ReviewBar.tsx, its switch and its films are in no other. */
export const REVIEW = (import.meta.env as Record<string, unknown> | undefined)?.VITE_PILL_REVIEW === "on";
/** What the hub said last, kept on the device: a page just opened is drawn by it until the hub speaks, so no icon changes
 *  as it does. */
let last = false;
try {
  last = localStorage.getItem(KEY) === "on";
} catch {}
let said: () => boolean | null = () => null;
/** Told once by the app: whether the hub offers capsules, or null while it has not said. */
export function capsulesSaidBy(says: () => boolean | null): void {
  said = says;
}
/** A review build's own switch (`?capsule=on|off`, ReviewBar.tsx): it wins over the hub's word. No other build has one. */
const asked = REVIEW && typeof location !== "undefined" ? new URLSearchParams(location.search).get("capsule") : null;
const [own, setOwn] = createSignal<boolean | null>(asked === "on" ? true : asked === "off" ? false : null, { ownedWrite: true });
export const setCrafted = (on: boolean): void => void setOwn(on);

export const crafted = (): boolean => own() ?? said() ?? last;
/** The hub has said so, this time: for what plays before anything is on screen to be put right. */
export const offered = (): boolean => own() ?? said() === true;

/** Says it on the page (`html[data-capsule]`, for craft.css), and keeps the hub's word for the next time it is opened. */
export function markCrafted(on: boolean): void {
  if (typeof document !== "undefined") document.documentElement.toggleAttribute("data-capsule", on);
  const word = said();
  if (word === null || word === last) return;
  last = word;
  try {
    localStorage.setItem(KEY, word ? "on" : "off");
  } catch {}
}
if (last || own()) markCrafted(true);
