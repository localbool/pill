// The end of it: Pill's own capsule leaves the guide for the logo, and the app comes in round it, as after a first sync
// (craft/LaunchLayer.tsx). The guide is closed at once and the page under it is live from then: the flight is only seen.

import type { Place } from "../../route";
import { sendCapsule } from "../../craft/flight";
import { LOGO } from "../../craft/launch";
import { STAND, enter, logo } from "../../craft/LaunchLayer";
import { canDraw } from "../../craft/engine";
import { less } from "../../craft/clock";
import { hapticNotify } from "../../platform/haptics";
import { closeOnboarding } from "../host";
import type { Take } from "./take";

/** However it goes, the logo is whole again by then. */
const END_MS = 4000;
const page = document.documentElement.dataset;

/** Closes the guide for `to`: false where it was held open (a name the hub refused); else whether the app `comes` in, or
 *  is `there` at once (less motion asked, or nothing to draw the flight with). */
export async function arrive(take: Take, to: Place): Promise<false | "comes" | "there"> {
  const cv = document.querySelector<HTMLCanvasElement>(".ofl-cv[data-on]")?.getBoundingClientRect();
  const from = take.where();
  if (!(await closeOnboarding(to))) return false;
  hapticNotify("success");
  if (!cv || less() || !canDraw()) return "there";
  await new Promise<void>((r) => requestAnimationFrame(() => r()));
  enter();
  // with no logo on screen to go to, the app comes in, and that is all
  if (!logo()) return "comes";
  page.launch = "in";
  let late: ReturnType<typeof setTimeout> | undefined;
  const landed = () => {
    clearTimeout(late);
    delete page.launch;
  };
  late = setTimeout(landed, END_MS);
  sendCapsule({ finish: LOGO, print: from.words, lean: from.q, rest: STAND, from: { x: cv.left + from.x, y: cv.top + from.y, len: from.len }, to: logo, secs: 1.05, landed });
  return "comes";
}
