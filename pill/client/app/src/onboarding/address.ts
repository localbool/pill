// The setup guide's screens and how each is written in the address: all the router (`route.ts`), and so the first
// screen, needs of the guide. What the guide shows is `data.ts`, its rules `state.ts`. Pure.

/** The setup guide's screens, as the address names them (`#/onboarding/<step>`). Welcome is `#/onboarding`. */
export type OnboardingStep = "welcome" | "how" | "join" | "assistant" | "harnesses" | "memory" | "permissions" | "devices" | "agent" | "ready";
export const ONBOARDING_STEPS: readonly OnboardingStep[] = ["welcome", "how", "join", "assistant", "harnesses", "memory", "permissions", "devices", "agent", "ready"];

/** The tour's ideas (`BEATS` in data.ts), each with an address of its own. */
export const BEAT_COUNT = 5;

export interface OnboardingPlace {
  step: OnboardingStep;
  /** The tour's idea, 1 to 5, on `how`. */
  beat?: number;
}

/** The guide's place from the address parts after `onboarding` (`how/3`, `assistant`). Anything else is the welcome. */
export function onboardingFromParts(parts: readonly string[]): OnboardingPlace {
  const [a = "", b = ""] = parts;
  if (a === "how") {
    const n = Math.min(BEAT_COUNT, Math.max(1, parseInt(b, 10) || 1));
    return { step: "how", beat: n };
  }
  if ((ONBOARDING_STEPS as readonly string[]).includes(a) && a !== "welcome" && a !== "how") return { step: a as OnboardingStep };
  return { step: "welcome" };
}

/** The address of a place in the guide, after `#/`: `onboarding`, `onboarding/how/2`, `onboarding/devices`. */
export function onboardingPath(p: OnboardingPlace): string {
  if (p.step === "welcome") return "onboarding";
  if (p.step === "how") return `onboarding/how/${Math.min(BEAT_COUNT, Math.max(1, p.beat ?? 1))}`;
  return `onboarding/${p.step}`;
}
