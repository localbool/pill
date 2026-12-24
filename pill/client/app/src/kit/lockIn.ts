// The rare moments (Wave N9e): something is joined to Pill, or nothing is left to do. Each plays once, on the thing
// itself, and rests as part of the page. Compositor properties alone, `fill: "none"`, and with less motion asked the end
// is simply there (the finger still feels it).
//
// Lock-in. What was connected comes down the last few pixels onto its place as a ring closes round it. They meet at one
// moment, `CONTACT_MS`, and everything answers that moment: the finger feels it, the whole gives and springs back, the
// ring goes, the tick lands, the words come up. A thing seated, not a celebration: nothing flies off it.
//
// These two answer no press: what they show was waited for with its screen open (a phone being paired, a sign-in in
// another window), so they are the one exception to a motion answering a hand. The page must be in front.

import { hapticDetent, hapticNotify } from "../platform/haptics";
import { EASE_ARRIVE, reducedMotion, springEase } from "../shell/spatialTransition";
import { plays } from "./pieces";

export const SEAL_ID = "n9e";
/** When the ring and the thing meet: what comes after is an answer to it. */
export const CONTACT_MS = 210;
export const SEAL_MS = 760;
/** All clear, from the line to the last word; and the moment before it, for the last ask to have gone. */
export const EXHALE_MS = 1280;
const LEAD_MS = 100;

/** Down onto it: gathering speed, stopped by what it meets. */
const FALL = "cubic-bezier(0.55, 0, 0.85, 0.55)";
const SETTLE = "cubic-bezier(0.22, 1, 0.36, 1)";
const spring = (): string => springEase(SETTLE);

function run(el: Element | null | undefined, frames: Keyframe[], ms: number): void {
  if (!el || typeof el.animate !== "function") return;
  try {
    el.animate(frames, { duration: ms, id: SEAL_ID, fill: "none" });
  } catch {
    /* it stands as it is */
  }
}
const inFront = (): boolean => document.visibilityState === "visible";
/** Rises into place from `at` ms: kept where it starts until then by its own frames. */
function rise(el: Element | null | undefined, at: number, ms: number, whole: number, px: number, ease = SETTLE): void {
  const o = (t: number) => Math.min(1, t / whole);
  run(el, [{ translate: `0 ${px}px`, offset: 0 }, { translate: `0 ${px}px`, offset: o(at), easing: ease }, { translate: "0 0", offset: o(at + ms) }, { translate: "0 0", offset: 1 }], whole);
  run(el, [{ opacity: 0, offset: 0 }, { opacity: 0, offset: o(at) }, { opacity: 1, offset: o(at + Math.min(ms, 220)) }, { opacity: 1, offset: 1 }], whole);
}

/** What is felt `ms` from now, unless what it belongs to has gone by then: how to call it off. */
function felt(tap: () => void, ms: number): () => void {
  const t = setTimeout(tap, ms);
  return () => clearTimeout(t);
}

/** Locks `seal` (Seal.tsx) in, and brings up the words said with it (`words`), one after another. Its end: once it leaves the screen, nothing more is felt. */
export function lockIn(seal: HTMLElement | null | undefined, words: readonly Element[] = []): (() => void) | undefined {
  if (!seal || !plays("seal") || !inFront()) return;
  if (reducedMotion()) return void hapticNotify("success");
  const part = (c: string) => seal.querySelector(`:scope > ${c}`);
  const at = CONTACT_MS / SEAL_MS;
  const o = (ms: number) => Math.min(1, ms / SEAL_MS);
  run(part(".seal-w"), [{ opacity: 0, scale: "0.9", offset: 0, easing: SETTLE }, { opacity: 1, scale: "1", offset: at }, { opacity: 1, scale: "1", offset: 1 }], SEAL_MS);
  run(part(".seal-i"), [{ opacity: 0, translate: "0 -10px", scale: "1.2", offset: 0, easing: FALL }, { opacity: 1, offset: at * 0.6 }, { opacity: 1, translate: "0 0", scale: "1", offset: at }, { opacity: 1, translate: "0 0", scale: "1", offset: 1 }], SEAL_MS);
  run(part(".seal-r"), [{ scale: "1.4", offset: 0, easing: FALL }, { scale: "1", offset: at }, { scale: "1", offset: 1 }], SEAL_MS);
  run(part(".seal-r"), [{ opacity: 0, offset: 0 }, { opacity: 0.9, offset: at * 0.7 }, { opacity: 1, offset: at }, { opacity: 1, offset: o(CONTACT_MS + 90) }, { opacity: 0, offset: o(CONTACT_MS + 420) }, { opacity: 0, offset: 1 }], SEAL_MS);
  // The whole gives as they meet, and comes back.
  run(seal, [{ scale: "1", offset: 0 }, { scale: "1", offset: at, easing: "cubic-bezier(0.3, 0.7, 0.4, 1)" }, { scale: "0.93", offset: o(CONTACT_MS + 70), easing: spring() }, { scale: "1", offset: o(CONTACT_MS + 440) }, { scale: "1", offset: 1 }], SEAL_MS);
  run(part(".seal-k"), [{ opacity: 0, scale: "0.3", offset: 0 }, { opacity: 0, scale: "0.3", offset: o(CONTACT_MS + 60), easing: spring() }, { opacity: 1, scale: "1", offset: o(CONTACT_MS + 420) }, { opacity: 1, scale: "1", offset: 1 }], SEAL_MS);
  words.forEach((w, i) => rise(w, CONTACT_MS + 40 + i * 50, 380, SEAL_MS + i * 50, 8));
  return felt(() => hapticNotify("success"), CONTACT_MS);
}

/** All clear (`asks/AllClear.tsx`): the line draws in, the tick is where it went, and the words come up behind it. */
export function exhale(el: HTMLElement | null | undefined): (() => void) | undefined {
  if (!el || !plays("handoff") || !inFront()) return;
  if (reducedMotion()) return void hapticDetent();
  const o = (ms: number) => Math.min(1, (LEAD_MS + ms) / EXHALE_MS);
  const mark = el.querySelector(".aclr-mk");
  const line = mark?.querySelector<HTMLElement>(":scope > .aclr-ln");
  // As wide as the asks were (a pane's reading column), to the width of its own point.
  const wide = Math.min(752, el.clientWidth) / Math.max(1, line?.clientWidth ?? 1);
  run(line, [{ scale: `${wide} 1`, offset: 0 }, { scale: `${wide} 1`, offset: o(0), easing: "cubic-bezier(0.6, 0, 0.2, 1)" }, { scale: "0.4 1", offset: o(420) }, { scale: "0.4 1", offset: 1 }], EXHALE_MS);
  run(line, [{ opacity: 0, offset: 0 }, { opacity: 0, offset: o(0) }, { opacity: 1, offset: o(70) }, { opacity: 1, offset: o(430) }, { opacity: 0, offset: o(470) }, { opacity: 0, offset: 1 }], EXHALE_MS);
  const tick = mark?.querySelector(":scope > .aclr-d");
  run(tick, [{ scale: "0.12", offset: 0 }, { scale: "0.12", offset: o(380), easing: spring() }, { scale: "1", offset: o(820) }, { scale: "1", offset: 1 }], EXHALE_MS);
  run(tick, [{ opacity: 0, offset: 0 }, { opacity: 0, offset: o(380) }, { opacity: 1, offset: o(420) }, { opacity: 1, offset: 1 }], EXHALE_MS);
  // The tick itself is drawn from its start, uncovered along its own way.
  run(tick?.querySelector("svg"), [{ clipPath: "inset(0 100% 0 0)", offset: 0 }, { clipPath: "inset(0 100% 0 0)", offset: o(520), easing: SETTLE }, { clipPath: "inset(0 0% 0 0)", offset: o(800) }, { clipPath: "inset(0 0% 0 0)", offset: 1 }], EXHALE_MS);
  [...el.querySelectorAll(":scope > :not(.aclr-mk)")].forEach((w, i) => rise(w, LEAD_MS + 540 + i * 70, 560, EXHALE_MS + i * 70, 10, EASE_ARRIVE));
  return felt(hapticDetent, LEAD_MS + 520);
}
