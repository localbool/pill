// Low-bandwidth mode, as every screen asks it: whether what loads by itself is held here until a person asks for it. A leaf
// that imports nothing of the app, as `asks/historyOffered.ts` is: `features.ts`, which holds the hub's word and the line's
// status, tells it how to read them as it loads. Until then, and on a hub that does not offer it, nothing is held.
//
// What is drawn differently decides once, as it is first drawn (`decideLowBandwidth`), so nothing on screen turns into
// something else under who reads it as the line changes.

import { createSignal } from "solid-js";

/** How this device takes its line (`HubConfig.lowBandwidth`, `Status.lowBandwidth`): as it is measured, or as the person said. */
export type LowBandwidthMode = "auto" | "on" | "off";

/** What the line says of it now. */
export interface LowBandwidthRead {
  /** The hub offers the part (`feat:low_bandwidth_mode`). */
  offered: boolean;
  /** The hub has said what it offers, on this line or one before it. */
  known: boolean;
  /** The line is open and the hub has not said yet what it offers. */
  waiting: boolean;
  open: boolean;
  /** The line is taken as a slow one (`Status.slowLink`), whatever way it is on. */
  slow: boolean;
  mode: LowBandwidthMode;
  /** The line's round trip, smoothed, in ms; null before one was measured. */
  rttMs: number | null;
}

const NONE: LowBandwidthRead = { offered: false, known: false, waiting: false, open: false, slow: false, mode: "auto", rttMs: null };
let ask: () => LowBandwidthRead = () => NONE;

/** Says how to read the line; until it is said, nothing is held. */
export function lowBandwidthReadBy(read: () => LowBandwidthRead): void {
  ask = read;
}

/** A state put up by hand, for the tests, the layout lint and the screenshots (`__pill.showLowBandwidth`). */
export interface LowBandwidthPreview {
  mode?: LowBandwidthMode;
  slowLink?: boolean;
  rttMs?: number | null;
  /** Before the first line opened: nothing is known of the hub, nor of the line. */
  connecting?: boolean;
}
const [preview, setPreview] = createSignal<LowBandwidthPreview | null>(null, { ownedWrite: true });

/** Puts a state up by hand on an open line of a hub that offers the part (null takes it down). Tests and dev only. */
export function showLowBandwidth(p: LowBandwidthPreview | null): void {
  setPreview(p ? { ...p } : null);
}

/** What the line says now, or what was put up by hand. */
export function lowBandwidthRead(): LowBandwidthRead {
  const p = preview();
  if (!p) return ask();
  if (p.connecting) return NONE;
  const mode = p.mode ?? "auto";
  return { offered: true, known: true, waiting: false, open: true, slow: mode === "auto" ? p.slowLink === true : mode === "on", mode, rttMs: p.rttMs ?? null };
}

/** Whether what loads by itself is held now: the hub offers the part, and the line is taken as a slow one. */
export function lowBandwidth(): boolean {
  const r = lowBandwidthRead();
  return r.offered && r.slow;
}

/**
 * `lowBandwidth`, held to what it was when the hub had first said what it offers, and tracked until then: null while the
 * line is open and it has not (nothing is read), and false before any line opened (only what this device keeps can be
 * drawn, and it is), which is no answer yet: the app draws from its own copy before its first line opens.
 */
export interface LowBandwidthDecision {
  (): boolean | null;
  /** What it decides for is here already, or was asked for: not held, so what is drawn stays as it is. */
  keep: () => void;
  /** Lets go of it: decided anew when next asked (another picture in its place, a read the line dropped). */
  again: () => void;
}
export function decideLowBandwidth(): LowBandwidthDecision {
  let held: boolean | null = null;
  const decide = () => {
    if (held === null) {
      const r = lowBandwidthRead();
      if (r.waiting) return null;
      if (!r.known) return false;
      held = r.offered && r.slow;
    }
    return held;
  };
  return Object.assign(decide, { keep: () => void (held ??= false), again: () => void (held = null) });
}

/** A round trip as it is said: to the nearest 10 from 100 up, so the figure never flickers over nothing. */
export const roundTrip = (ms: number): number => (ms >= 100 ? Math.round(ms / 10) * 10 : Math.round(ms));

/** The open line's round trip in ms as it is said, where the hub offers the part and one was measured; else null. */
export function lineMs(): number | null {
  const r = lowBandwidthRead();
  return r.offered && r.open && r.rttMs !== null ? roundTrip(r.rttMs) : null;
}

// ------------------------------------------------------------------------------------------------ what is held

/** A picture, a clip or a recording of at most this many bytes loads by itself all the same. */
export const HELD_OVER = 32 << 10;
/** What is read of one to learn how large it is, and mostly its dimensions. */
export const HELD_PROBE = 4 << 10;
/** Presses this soon after the last are the same press: a double tap on Load never cancels it. */
export const PRESS_GUARD_MS = 400;

/** What is known of one held: how large it is and its dimensions, each null while it is not known. */
export interface HeldFacts {
  size: number | null;
  w?: number;
  h?: number;
  /** A phone's photo: loaded as the JPEG the hub makes of it. */
  heic?: boolean;
  /** Its file's own name, where the hub keeps it under one. */
  name?: string;
}

/** One held, thrown where its bytes would be: what its first bytes said of it. */
export class HeldBack extends Error {
  constructor(readonly facts: HeldFacts) {
    super("Held until asked for");
  }
}

/** Whether a press is one of its own: false for one within `PRESS_GUARD_MS` of the last taken. */
export function pressGuard(now: () => number = () => performance.now()): () => boolean {
  let at = Number.NEGATIVE_INFINITY;
  return () => {
    const t = now();
    if (t - at < PRESS_GUARD_MS) return false;
    at = t;
    return true;
  };
}

// The loads a person asked for that still run: each goes on while what showed it is scrolled away, and ends on Cancel, or as
// the screen it is on is left (`files/threadFile.ts`).
const asked = new Set<() => void>();
/** Keeps how to stop a load asked for, until it has ended; the function returned forgets it. */
export function askedLoad(stop: () => void): () => void {
  asked.add(stop);
  return () => void asked.delete(stop);
}
/** Stops every load asked for that still runs. */
export function stopAskedLoads(): void {
  for (const stop of [...asked]) stop();
  asked.clear();
}
