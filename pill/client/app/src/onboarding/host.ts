// Opening and closing the setup guide. It is a screen of its own (`#/onboarding/...`), drawn over Home: closing it
// (Later, Start, Escape) writes `WELCOME_SEEN` so it never opens by itself again, and goes Home or where asked. A name
// typed on the assistant step and refused holds it open there, the name as typed and the hub's words beside it.

import { createSignal } from "solid-js";
import { go, place } from "../route";
import type { Place } from "../route";
import { WELCOME_SEEN } from "./state";
import { nameDirty, resetName, saveName } from "./name";
import { setViaPick } from "./pick";
import { openOnboarding } from "./parts";
import { forgetResume } from "./live";

export { openOnboarding };

/** Whether the guide has been opened by itself, or never will be on this page (`useAutoOpen`): what waits for it to be
 *  out of the way (Home's card for the AppImage) is not put up for the moment before it opens. */
const [guideDecided, setGuideDecided] = createSignal(false, { ownedWrite: true });
export { guideDecided, setGuideDecided };

/** The guide is on screen. */
export const isOnboardingOpen = (): boolean => place().screen.kind === "onboarding";

let sealed = false;
/** Whether "You're set" has locked in already, this visit: come back to from one of its rows, it is there as it stands. */
export function sealedBefore(): boolean {
  const was = sealed;
  sealed = true;
  return was;
}

/** What the guide held for this visit only (a typed name, a picked way, its end shown, where to come back to):
 *  forgotten once it closes. */
export function forgetVisit(): void {
  sealed = false;
  forgetResume();
  resetName();
  setViaPick(null);
}

/** Marks the guide seen on this device: it never opens by itself again (it can always be opened by hand). */
export function markSeen(): void {
  try {
    localStorage.setItem(WELCOME_SEEN, "1");
  } catch {
    // Private mode: it may open again on the next visit.
  }
}

let closing = false;
/**
 * Closes the guide, once a name typed and not saved yet is saved: a refusal keeps the guide open on the assistant
 * step. `to` is where it goes: Home by default, in the project it was opened over.
 */
export async function closeOnboarding(to?: Place): Promise<boolean> {
  if (closing) return false;
  closing = true;
  try {
    if (nameDirty() && !(await saveName())) {
      if (isOnboardingOpen()) openOnboarding("assistant");
      return false;
    }
    markSeen();
    forgetVisit();
    if (isOnboardingOpen()) go(to ?? { project: place().project, screen: { kind: "none" } });
    return true;
  } finally {
    closing = false;
  }
}
