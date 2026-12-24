// How a Pill Pal is cut for its height: one rule everywhere. A pal is always the whole bot, feet to hat,
// in a portrait stage it fills, standing on the surface it owns with no tile behind it. Never a head crop.
//
// - 96px and taller: Window B, with the Crown Halo floating over the head (when the harness is known).
// - 56 to 95px: Window A, the whole body, no halo.
// - 28 to 55px: Window A, the small cut (heavier contour, larger eyes, no mouth, no halo), so the whole
//   figure still reads.
// - Under 28px: no figure at all, the hue capsule.
//
// Pure numbers, no three: the main chunk sizes its boxes from this before the renderer loads.

export type Facing = "front" | "left" | "right";

/** A world-space window the camera fills: from the floor (just under the feet) to over the hat or the halo. */
export interface Window {
  bottom: number;
  top: number;
  width: number;
}

/** Feet to hat (108:158). */
export const WIN_A: Window = { bottom: -0.06, top: 1.52, width: 1.08 };
/** Feet to the top of the Crown Halo (108:202). */
export const WIN_B: Window = { bottom: -0.06, top: 1.96, width: 1.08 };

export const CAPSULE_BELOW = 28;
export const SMALL_BELOW = 56;
export const HALO_FROM = 96;

/** The small cut's legibility overrides. */
export const SMALL = { ink: 3.4, eyeK: 1.32 } as const;

export interface Cut {
  /** Under 28px: the hue capsule, no figure. */
  capsule: boolean;
  win: "A" | "B";
  /** The Crown Halo floats over the head. */
  halo: boolean;
  /** The small cut: ink 3.4, eyes 1.32, no mouth, no halo. */
  small: boolean;
  /** Width over height of the stage. */
  aspect: number;
}

/** The cut for a pal `h` CSS pixels tall. `harness`: whether it has a Crown Halo to show at all. */
export function cutFor(h: number, harness = true): Cut {
  if (h < CAPSULE_BELOW) return { capsule: true, win: "A", halo: false, small: true, aspect: 1 };
  const halo = h >= HALO_FROM && harness;
  const win = halo ? WIN_B : WIN_A;
  return { capsule: false, win: halo ? "B" : "A", halo, small: h < SMALL_BELOW, aspect: win.width / (win.top - win.bottom) };
}

/** The stage's width for a pal `h` CSS pixels tall (the capsule's box is square). */
export function widthFor(h: number, harness = true): number {
  const c = cutFor(h, harness);
  return c.capsule ? Math.round(h) : Math.round(h * c.aspect);
}

/** Which way it turns, as a yaw about its feet: right turns its face towards the right of the screen. */
export function yawOf(facing: Facing | undefined, yaw?: number): number {
  if (typeof yaw === "number" && Number.isFinite(yaw)) return yaw;
  return facing === "right" ? 0.3 : facing === "left" ? -0.3 : 0;
}
