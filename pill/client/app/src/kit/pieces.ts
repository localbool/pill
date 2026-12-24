// The second wave of motion (N9e), piece by piece: whether each plays. In a build anyone uses this is settled here and
// nothing else decides it. A build made for a review (`VITE_PILL_REVIEW=on`) has a switch for each (craft/ReviewBar.tsx),
// so what it changes can be looked at beside what it replaces. A leaf: it knows no engine and needs no window.

import { createSignal } from "solid-js";

/** A build made for a review: its bar, its switches and its samples are in no other. */
export const REVIEW = (import.meta.env as Record<string, unknown> | undefined)?.VITE_PILL_REVIEW === "on";

/**
 * - `handoff`: an ask answered in Focus leaves by what was done to it and the next comes in; the last leaves All clear.
 * - `seal`: what was just connected or paired is seen to lock in.
 * - `files`: a file between the Side Panel, Full screen and Compare is one move, and a finger pulls it away.
 */
export type Piece = "handoff" | "seal" | "files";
const [off, setOff] = createSignal<Readonly<Partial<Record<Piece, true>>>>({}, { ownedWrite: true });
export const plays = (p: Piece): boolean => !REVIEW || !off()[p];
export const setPlays = (p: Piece, on: boolean): void => {
  setOff((was) => {
    const next = { ...was };
    if (on) delete next[p];
    else next[p] = true;
    return next;
  });
};

/** A review build's sample of a device just paired, for the pairing box on screen (`settings/Devices.tsx`): none is made. */
export interface SampleDevice {
  id: string;
  name: string;
  os: string;
}
const [paired, setPaired] = createSignal<SampleDevice | null>(null, { ownedWrite: true });
export const samplePaired = paired;
export const setSamplePaired = (d: SampleDevice | null): void => void setPaired(d);
/** A review build's sample of the setup finished, on its last screen (`onboarding/steps.tsx`). */
const [ready, setReady] = createSignal(false, { ownedWrite: true });
export const sampleReady = ready;
export const setSampleReady = (on: boolean): void => void setReady(on);
