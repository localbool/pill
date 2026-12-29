// A capsule goes from one place on the page to another: a project just made to its place on the rail, an outcome shipped
// to its project, the last one of the first sync to the logo. One canvas over the page, the same object all the way,
// drawn at every size it passes through.

import type { Finish } from "./finishes";
import { canDraw, lags } from "./engine";
import { Stage } from "./stage";
import { drawn, ease, filmed, less, springy } from "./clock";
import { axis, clamp, mix, mul, slerp } from "./math";
import type { Q } from "./math";
import { LIE } from "./ring";

export interface Leg {
  x: number;
  y: number;
  len: number;
  /** There it lies with its name to be read, rather than standing as an icon does; and it does not turn on its way. */
  lies?: boolean;
  /** It goes into what is there, rather than staying on it. */
  into?: boolean;
}
export interface Flight {
  finish: Finish;
  print?: string;
  from: Leg;
  /** Asked until it lands: the rail may still be making room. */
  to: () => Leg | null;
  landed: () => void;
  secs?: number;
  /** How it stands as it leaves; left out, lying to be read, as a new project's. */
  lean?: Q;
  /** How it stands as it lands; left out, as it does on the rail. */
  rest?: Q;
  /** The longest it is drawn on its way; left out, as long as where it leaves from or is known to go. */
  most?: number;
  /** How long it waits, in the air, for a place to be made for it (seconds). */
  patience?: number;
}
/** How a capsule leans where it is an icon (art/). */
export const RAIL: Q = mul(axis(0, 0, 1, -0.62), axis(1, 0, 0, 0.12));
const FAR = 14;

export interface Flying {
  /** Calls it off, and it is gone; `landed` is not told. */
  off: () => void;
  /** It has landed, or was called off: nothing is on its way any more. */
  over: () => boolean;
}
/** Sends it. It always lands, or is called off: where it cannot be drawn, or not without holding the page up, at once. It
 *  is sent from the tap that answers or makes what it stands for, and that never waits for a picture. */
export function sendCapsule(o: Flight): Flying {
  if (less() || !canDraw() || (lags() && !filmed())) return o.landed(), { off: () => {}, over: () => true };
  // The rail may not have its button yet: it is asked again as the capsule goes.
  let end: Leg | null = null;
  const box = Math.ceil(Math.max(o.from.len, o.most ?? o.to()?.len ?? 0) * 1.5);
  const cv = document.createElement("canvas");
  cv.className = "cft-flight";
  cv.setAttribute("aria-hidden", "true");
  cv.style.width = cv.style.height = `${box}px`;
  document.body.append(cv);
  // Over whatever closes as it leaves: the picture of a closed window is in the page's top layer (kit/motion.ts), and what
  // was put there last is over the rest. So it is put there, and again on its first frames, as that picture comes.
  let raised = 0;
  const raise = () => {
    if (!cv.showPopover || raised > 2) return;
    if (raised++) cv.hidePopover();
    else cv.popover = "manual";
    cv.showPopover();
  };
  raise();
  const SECS = o.secs ?? 0.92;
  const from = o.lean ?? LIE;
  let t = 0;
  let wait = 0;
  let there = false;
  const settle = springy(1, 0.36, 0.3);
  // what it came to is drawn under it before it goes
  let over = false;
  /** Said once: as it goes into what it reached, or else as it is over, however that comes about. */
  let told = false;
  const tell = () => {
    if (told) return;
    told = true;
    o.landed();
  };
  const done = () => {
    if (over) return;
    over = true;
    tell();
    drawn(() => (stage.dispose(), cv.remove()));
  };
  const stage: Stage = new Stage(cv, box, box, (dt) => {
    if (dt) raise();
    end = o.to() ?? end;
    // held where it is until there is a place for it; with none in a moment, it is simply there
    if (!end) {
      wait += dt;
      if (wait > (o.patience ?? 1.2)) done();
    } else t += dt;
    const u = clamp(t / SECS);
    const e = end ?? o.from;
    // up a little first, as a thing picked up is, then down to its place
    const g = ease.inOut(u);
    const x = mix(o.from.x, e.x, g);
    const y = mix(o.from.y, e.y, ease.inOut(clamp(u * 1.06))) - Math.sin(Math.PI * u) * 46;
    const len = mix(o.from.len, e.len, ease.out(u) * 0.35 + g * 0.65);
    cv.style.transform = `translate(${x - box / 2}px,${y - box / 2}px)`;
    if (e.into) cv.style.opacity = String(1 - clamp((u - 0.9) / 0.1));
    if (u >= 1 && !there) {
      there = true;
      if (e.into) tell();
      else settle.v = -5;
    }
    const more = !e.into && settle.step(dt);
    const k = (len / 2.5) * (there ? settle.x : 1);
    const turn = e.lies ? 0 : g * Math.PI * 2;
    if (there && !more) done();
    return {
      moving: !there || more,
      scene: { caps: [{ finish: o.finish, at: [0, 0, 0], q: mul(slerp(from, e.lies ? LIE : (o.rest ?? RAIL), g), axis(0, 1, 0, turn)), print: o.print, inked: e.lies ? 1 : 1 - clamp(u * 2.2) }], cam: { far: FAR, lens: 2 * (180 / Math.PI) * Math.atan(box / (2 * k * FAR)), down: 0.04 }, shade: 0 },
    };
  }, { passing: true, lost: () => done() });
  // in the same frame that the one it takes over from is put away
  stage.now();
  return {
    off: () => {
      over = true;
      stage.dispose();
      cv.remove();
    },
    over: () => over,
  };
}
