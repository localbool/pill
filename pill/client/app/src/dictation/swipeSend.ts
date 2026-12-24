// Hold the tick, swipe up, let go: sent at once (waves/active #50045). While a recording goes, the bar's Done (the tick)
// is also the start of a gesture: held a moment, or dragged up a little, a Send pill rises above it; dragged on up to the
// pill it arms (a detent under the finger); let go there, the recording stops and the message goes as soon as its words
// are written down. A quick tap, or a release back on the tick, is Done as ever; a drag off to the side lets the gesture
// go and the recording carries on.
//
// Pure: positions and times in, a state out, so tests drive it without a page (`VoiceComposerBar.tsx` reads pointers).

/** Held this long, the Send pill rises. */
export const HOLD_REVEAL_MS = 180;
/** Dragged up this far, it rises at once. */
export const DRAG_REVEAL_PX = 10;
/** Dragged up this far, it arms: a release sends. */
export const ARM_UP_PX = 42;
/** Back under this, it disarms: 8px less than it took to arm, so a finger resting at the edge never flickers. */
export const DISARM_UP_PX = 34;
/** Dragged this far to either side, the gesture is let go: the recording carries on. */
export const CANCEL_SIDE_PX = 72;
/** Released lower than this (the pill shown, never armed): back on the tick, so Done. */
export const TAP_RETURN_PX = 28;

export type SwipeState = "idle" | "pressing" | "revealed" | "armed" | "aborted";

export interface Swipe {
  state: SwipeState;
  /** Where and when the press began. */
  x0: number;
  y0: number;
  t0: number;
  /** How far up the pointer is now (positive up), and to the side. */
  up: number;
  side: number;
}

/** What a release does: Done, send at once, or nothing (the recording carries on). */
export type Release = "done" | "send" | "none";

/** What a change feels like under the finger (`platform/haptics.ts`): a tick as the pill rises or disarms, a detent as it arms. */
export type Cue = "tick" | "detent" | null;

export const IDLE: Swipe = { state: "idle", x0: 0, y0: 0, t0: 0, up: 0, side: 0 };

/** A press on the tick. */
export function press(x: number, y: number, t: number): Swipe {
  return { state: "pressing", x0: x, y0: y, t0: t, up: 0, side: 0 };
}

/** Held: once `HOLD_REVEAL_MS` have passed since the press, the pill rises. */
export function hold(s: Swipe, t: number): Swipe {
  if (s.state !== "pressing" || t - s.t0 < HOLD_REVEAL_MS) return s;
  return { ...s, state: armedAt(s.up) ? "armed" : "revealed" };
}

const armedAt = (up: number) => up >= ARM_UP_PX;

/** The pointer moved. */
export function move(s: Swipe, x: number, y: number): Swipe {
  if (s.state === "idle" || s.state === "aborted") return s;
  const up = s.y0 - y;
  const side = Math.abs(x - s.x0);
  const next = { ...s, up, side };
  if (side >= CANCEL_SIDE_PX) return { ...next, state: "aborted" };
  switch (s.state) {
    case "pressing":
      if (up >= DRAG_REVEAL_PX) return { ...next, state: armedAt(up) ? "armed" : "revealed" };
      return next;
    case "revealed":
      return { ...next, state: armedAt(up) ? "armed" : "revealed" };
    case "armed":
      return { ...next, state: up < DISARM_UP_PX ? "revealed" : "armed" };
  }
  return next;
}

/** Let go: what it does. */
export function release(s: Swipe): Release {
  switch (s.state) {
    case "pressing":
      // Dragged down off the tick (within the side margin): let go there, nothing; a tap stays a tap.
      return s.up < -TAP_RETURN_PX ? "none" : "done";
    case "armed":
      return "send";
    case "revealed":
      return s.up < -TAP_RETURN_PX || s.up >= TAP_RETURN_PX ? "none" : "done";
    default:
      return "none";
  }
}

/** How far the pull is towards arming, in [0, 1]: drawn as the pill's rise (`--vcb-pull`). */
export function pullOf(s: Swipe): number {
  if (s.state !== "revealed" && s.state !== "armed") return 0;
  return Math.max(0, Math.min(1, s.up / ARM_UP_PX));
}

/** What a change of state feels like. */
export function cueOf(from: SwipeState, to: SwipeState): Cue {
  if (from === to) return null;
  if (to === "armed") return "detent";
  if (to === "revealed" && (from === "pressing" || from === "armed")) return "tick";
  return null;
}

/** Whether the Send pill is shown. */
export const shows = (s: SwipeState): boolean => s === "revealed" || s === "armed";
