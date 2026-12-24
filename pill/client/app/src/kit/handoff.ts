// One ask hands over to the next (Wave N9e), in Focus and in a Quick review. The ask just dealt with leaves by what was
// done to it, and the one after it comes up into its place:
//
//   answered   lifts away, up and a little back: it is sent
//   dismissed  sinks back where it stood: it is let go
//   snoozed    slides off toward the end of the line: it is for later
//   undone     the film run backwards: the ask on screen goes back down, and the one taken back comes down from above
//   stepped    nothing leaves (nothing was done); the next one comes in a little from the side it was on
//
// The one leaving gathers speed and the one coming loses it, so the two read as one movement handed on. They are never
// both readable: the first is all but gone before the second can be read (two texts fading through each other are a smear).
// What both have stays still: the row of Back and the counter, and the answer bar, which is under the hand.
//
// It answers the press itself: the one dealt with goes at once, before the next is there. An app takes a moment to draw a
// screen (a tenth of a second on a fast Mac), and that moment is spent inside the leaving, where it cannot be felt.
//
// It keeps the rules of kit/motion.ts. The next ask is open and takes keys as soon as it is drawn: what leaves is a
// picture of the last one, made as it goes, that takes no press and is read by no one. Compositor properties alone,
// `fill: "none"`, and nothing with less motion asked.

import { reducedMotion } from "../shell/spatialTransition";
import { handled, picture } from "./motion";
import { plays } from "./pieces";

/** What was done to the ask that leaves, or how the next was gone to. */
export type Verb = "answered" | "dismissed" | "snoozed" | "undone" | "next" | "previous";

export const HANDOFF_ID = "n9e";
/** The one that leaves, and the one that comes. */
export const OUT_MS = 170;
export const IN_MS = 360;
/** The one leaving can no longer be read past this. */
export const GONE_MS = 120;
/** The next one begins then, never before (or as soon as it is drawn, if that is later): two texts are never seen at once. */
export const AFTER_MS = GONE_MS - 10;
/** How long the next ask is waited for: past it, what was there is seen again, and the next is simply there. */
export const WAIT_MS = 700;
/** Leaving gathers speed; arriving loses it. */
const GOES = "cubic-bezier(0.5, 0, 0.9, 0.5)";
const COMES = "cubic-bezier(0.16, 1, 0.3, 1)";

export interface Path {
  x: number;
  y: number;
  scale: number;
}
const REST: Path = { x: 0, y: 0, scale: 1 };

/** Where an ask goes (`null`: nothing leaves) and where the next comes from, by what was done. Right to left, sideways turns round. */
export function paths(verb: Verb, rtl = false, sideways = false): { out: Path | null; from: Path } {
  const end = rtl ? -1 : 1;
  switch (verb) {
    case "answered":
      return { out: { x: 0, y: -40, scale: 0.975 }, from: { x: 0, y: 32, scale: 1 } };
    case "dismissed":
      return { out: { x: 0, y: 6, scale: 0.95 }, from: { x: 0, y: 24, scale: 1 } };
    case "snoozed":
      return { out: { x: 56 * end, y: 0, scale: 0.985 }, from: { x: 0, y: 24, scale: 1 } };
    case "undone":
      return { out: { x: 0, y: 32, scale: 1 }, from: { x: 0, y: -32, scale: 0.985 } };
    case "next":
      return { out: null, from: sideways ? { x: 16 * end, y: 0, scale: 1 } : { x: 0, y: 14, scale: 1 } };
    case "previous":
      return { out: null, from: sideways ? { x: -16 * end, y: 0, scale: 1 } : { x: 0, y: -14, scale: 1 } };
  }
}

const at = (p: Path): Keyframe => ({ translate: `${p.x}px ${p.y}px`, scale: `${p.scale}` });

/**
 * What comes in, its parts one after the other: each holds where it starts for `wait` ms (in its own frames, so nothing
 * is held by a fill), then settles. It can be read from `wait` + 120 ms.
 */
export function inFrames(from: Path, wait: number, whole = IN_MS): { move: Keyframe[]; fade: Keyframe[]; ms: number } {
  const ms = whole + wait;
  const hold = wait / ms;
  return {
    ms,
    move: [{ ...at(from), offset: 0 }, { ...at(from), offset: hold, easing: COMES }, { ...at(REST), offset: 1 }],
    fade: [{ opacity: 0, offset: 0 }, { opacity: 0, offset: hold }, { opacity: 1, offset: Math.min(1, (wait + 120) / ms) }, { opacity: 1, offset: 1 }],
  };
}

// ------------------------------------------------------------------------------------------------ the page

interface Left {
  verb: Verb;
  at: number;
  sideways: boolean;
  /** How far along a Quick review stood, for its hairline to go on from. */
  share: string;
}
let left: Left | null = null;
let shown: { stage: HTMLElement; timer: ReturnType<typeof setTimeout> } | null = null;

const now = (): number => performance.now();
const ARTICLE = ":scope > .akv-a";
const isRtl = (el: Element): boolean => getComputedStyle(el).direction === "rtl";

function clear(): void {
  const s = shown;
  shown = null;
  if (!s) return;
  clearTimeout(s.timer);
  s.stage.remove();
}

function run(el: Element | null | undefined, frames: Keyframe[], ms: number, easing = "linear", done?: () => void): void {
  if (!el || typeof el.animate !== "function") return void done?.();
  try {
    const a = el.animate(frames, { duration: ms, easing, id: HANDOFF_ID, fill: "none" });
    if (done) a.onfinish = a.oncancel = done;
  } catch {
    done?.();
  }
}

/**
 * The ask drawn in `root` is left now, and by what: called just before the address changes, while it still stands. What
 * leaves is pictured, cut to its pane (a long ask read half way leaves from where it was), and goes at once, over the
 * frame and after it in the page: the rules that lay an ask out by its place there lay the picture out too, and whatever
 * looks a part up by its class finds the live one first. The answer bar stays, under the hand that pressed it.
 */
export function handOff(root: HTMLElement | null | undefined, verb: Verb, opts: { sideways?: boolean } = {}): void {
  left = null;
  if (!root?.isConnected || !plays("handoff") || reducedMotion() || document.visibilityState !== "visible") return;
  left = { verb, at: now(), sideways: !!opts.sideways, share: root.querySelector<HTMLElement>(".rq-fill")?.style.transform ?? "" };
  const { out } = paths(verb, isRtl(root), left.sideways);
  const article = root.querySelector<HTMLElement>(ARTICLE);
  if (!article || !out) return;
  const pane = root.getBoundingClientRect();
  const head = root.querySelector(":scope > :is(.akv-nav, .pgh)")?.getBoundingClientRect();
  const top = Math.max(0, pane.top, head ? head.bottom : 0);
  const foot = Math.min(window.innerHeight, pane.bottom);
  const box = article.getBoundingClientRect();
  if (foot - top < 40 || !box.width || box.bottom <= top || box.top >= foot) return;
  clear();
  const { pic, scrolled } = picture(article, box);
  pic.removeAttribute("popover");
  // Its place is kept, so the rest of the picture stands where it stood.
  pic.querySelector<HTMLElement>(":scope > .akb")?.style.setProperty("visibility", "hidden");
  // The pane again, with nothing of its own.
  const stage = root.cloneNode(false) as HTMLElement;
  for (const a of ["id", "data-ask", "aria-busy", "data-review-queue", "data-handed"]) stage.removeAttribute(a);
  stage.dataset.uLeave = "handoff";
  stage.setAttribute("aria-hidden", "true");
  stage.setAttribute("inert", "");
  stage.style.cssText = `position:fixed;inset:auto;top:${top}px;left:${pane.left}px;width:${pane.width}px;height:${foot - top}px;min-height:0;max-width:none;margin:0;padding:0;overflow:clip;background:none;pointer-events:none;z-index:1;contain:layout paint style`;
  Object.assign(pic.style, { position: "absolute", top: `${box.top - top}px`, left: `${box.left - pane.left}px`, background: "none", transformOrigin: `50% ${Math.max(0, top - box.top) + (foot - top) * 0.4}px` });
  stage.append(pic);
  (root.parentElement ?? root).append(stage);
  for (const [part, y, x] of scrolled) (part.scrollTop = y), (part.scrollLeft = x);
  const mine = { stage, timer: setTimeout(clear, OUT_MS + 200) };
  shown = mine;
  run(pic, [at(REST), at(out)], OUT_MS, GOES);
  run(pic, [{ opacity: 1 }, { opacity: 0.6, offset: (GONE_MS / OUT_MS) * 0.45 }, { opacity: 0, offset: GONE_MS / OUT_MS }, { opacity: 0 }], OUT_MS, "linear", () => shown === mine && clear());
  // The live one is under its picture until the next takes its place. Held clear by an animation, never a style: should
  // no next ever come, it is simply there again.
  for (const part of article.querySelectorAll(":scope > :is(.akv-h, .akv-b, .akv-err)")) run(part, [{ opacity: 0 }, { opacity: 0 }], WAIT_MS);
}

/** Whether an ask was handed over just now, and to be taken by the screen that comes. */
export const handingOver = (): Verb | null => (left && now() - left.at < WAIT_MS ? left.verb : null);

/**
 * The next ask is drawn in `root` (or the list, after the last) and comes in. Called before it is painted once. False
 * when nothing was handed over: it is simply there.
 */
export function arriveFrom(root: HTMLElement | null | undefined): boolean {
  const l = left;
  left = null;
  if (!l || !root?.isConnected || now() - l.at > WAIT_MS || !handled(4000) || reducedMotion()) return false;
  const { out, from } = paths(l.verb, isRtl(root), l.sideways);
  const article = root.querySelector<HTMLElement>(ARTICLE);
  root.dataset.handed = "";
  if (!article) return true;
  const wait = out ? Math.max(0, AFTER_MS - (now() - l.at)) : 0;
  const parts: Array<[Element | null, number]> = [
    [article.querySelector(":scope > .akv-h"), wait],
    [article.querySelector(":scope > .akv-b"), wait + (out ? 28 : 0)],
  ];
  for (const [el, w] of parts) {
    const f = inFrames(from, w, out ? IN_MS : 220);
    run(el, f.move, f.ms);
    run(el, f.fade, f.ms);
  }
  // A phone's title stands in the head, which stays: its words alone come up.
  const f = inFrames(from, wait);
  run(root.querySelector(":scope > .pgh .akv-t > bdi"), f.fade, f.ms);
  // The counter and the hairline are the session's, not the ask's: they go on from where they stood.
  const fill = root.querySelector<HTMLElement>(".rq-fill");
  if (fill && l.share && fill.style.transform !== l.share) run(fill, [{ transform: l.share }, { transform: fill.style.transform }], IN_MS, COMES);
  return true;
}
