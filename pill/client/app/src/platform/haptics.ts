// The app's micro-haptics, in one place: what a press, a detent or an outcome feels like under the finger on the iOS
// and Android apps. A browser and the desktop app feel nothing (their bridge's haptics do nothing). Every call is safe:
// it never throws, never waits, and a bridge that has no way to tap (an older shell, a test's mock) is simply quiet.
//
// - `hapticTick()`: a selection tick, as a picker's wheel clicks: a tab chosen, a model picked, an effort set, a star.
//   Ticks closer than `TICK_COOLDOWN_MS` are one tick (a strip walked by the keyboard, a press and its focus).
// - `hapticDetent()`: a light impact as a gesture crosses a mark: a swipe back armed, a row's actions shown or its long
//   swipe reached, a sheet past where it lets go, or on to another of its heights.
// - `hapticImpact(style)`: an impact of a weight of the caller's choosing.
// - `hapticNotify(type)`: an outcome: an answer taken (`success`), one refused or a settle that did not hold (`warning`).
//   The same outcome said again within `NOTIFY_COOLDOWN_MS` (an answer sent part by part) is felt once.

import { getPlatform } from "./index";
import type { HapticImpact, HapticNotice, PlatformBridge } from "./types";

export type Haptics = PlatformBridge["haptics"];

/** Ticks closer together than this are felt as one. */
export const TICK_COOLDOWN_MS = 24;
/** The same outcome said again within this is felt once. */
export const NOTIFY_COOLDOWN_MS = 150;

/** What was felt, for a test to read (`setHaptics` with `record`). */
export type HapticEvent = { kind: "tick" } | { kind: "impact"; style: HapticImpact } | { kind: "notify"; type: HapticNotice };

let bridge: () => Haptics | null = () => getPlatform().haptics;
let clock: () => number = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
let record: HapticEvent[] | null = null;
let lastTick = Number.NEGATIVE_INFINITY;
let lastNotify: { type: HapticNotice; at: number } | null = null;

/**
 * Stands a bridge in for the device's (a test's, or none), with a clock of its own and a list that records each tap
 * felt. `resetHaptics` puts the device's back.
 */
export function setHaptics(opts: { bridge?: Haptics | null; now?: () => number; record?: HapticEvent[] | null }): void {
  if ("bridge" in opts) {
    const b = opts.bridge ?? null;
    bridge = () => b;
  }
  if (opts.now) clock = opts.now;
  if ("record" in opts) record = opts.record ?? null;
  lastTick = Number.NEGATIVE_INFINITY;
  lastNotify = null;
}

/** The device's own bridge and clock again, nothing recorded. */
export function resetHaptics(): void {
  bridge = () => getPlatform().haptics;
  clock = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
  record = null;
  lastTick = Number.NEGATIVE_INFINITY;
  lastNotify = null;
}

/** Runs a tap on the bridge, never throwing, never waited on. */
function feel(event: HapticEvent, fn: (h: Haptics) => Promise<void>): void {
  record?.push(event);
  try {
    const h = bridge();
    if (!h) return;
    // A mock may answer with no promise at all: either way, a rejection is let go.
    Promise.resolve(fn(h)).catch(() => {});
  } catch {
    // No bridge here (a page with no platform yet, a unit test's world): nothing to feel.
  }
}

/** A selection tick (a tab, a model, an effort, a star). False when it fell within the last tick's cooldown. */
export function hapticTick(): boolean {
  const at = clock();
  if (at - lastTick < TICK_COOLDOWN_MS) return false;
  lastTick = at;
  // An older shell has no selection tap of its own: the lightest impact stands in.
  feel({ kind: "tick" }, (h) => (h.selection ? h.selection() : h.impact("light")));
  return true;
}

/** A light impact as a gesture crosses a mark. */
export function hapticDetent(): void {
  feel({ kind: "impact", style: "light" }, (h) => h.impact("light"));
}

/** An impact of the given weight. */
export function hapticImpact(style: HapticImpact = "light"): void {
  feel({ kind: "impact", style }, (h) => h.impact(style));
}

/** An outcome: `success`, `warning` or `error`. False when the same one was just felt. */
export function hapticNotify(type: HapticNotice): boolean {
  const at = clock();
  if (lastNotify && lastNotify.type === type && at - lastNotify.at < NOTIFY_COOLDOWN_MS) return false;
  lastNotify = { type, at };
  feel({ kind: "notify", type }, (h) => h.notify(type));
  return true;
}
