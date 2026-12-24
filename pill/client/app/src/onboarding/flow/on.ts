// Whether the setup guide is the rebuilt one. The hub says so (`feat:onboarding_flow`, features.ts); where it does not,
// the guide is as it was. What the hub said last is kept on the device, so a guide opened by its address is drawn as the
// right one before the hub has spoken.

import { createSignal } from "solid-js";
import { hasFeature } from "../../features";
import { status } from "../../sync";
import { REVIEW } from "../../kit/pieces";

const KEY = "pill.onboarding-flow";
let last = false;
try {
  last = localStorage.getItem(KEY) === "on";
} catch {}
/** A review build's own switch (ReviewFlow.tsx): no other build has one. */
const [own, setOwn] = createSignal<boolean | null>(REVIEW ? true : null, { ownedWrite: true });
export const setFlow = (on: boolean): void => void setOwn(on);

export function flowOn(): boolean {
  const mine = own();
  if (mine !== null) return mine;
  if (!status()?.features) return last;
  const on = hasFeature("onboarding_flow");
  if (on !== last) {
    last = on;
    try {
      localStorage.setItem(KEY, on ? "on" : "off");
    } catch {}
  }
  return on;
}
