// A review build's samples (`VITE_PILL_REVIEW=on`): a sign-in finished, a phone paired, an agent at work, as the guide
// would show the real ones. Nothing is signed in and no device is made. In any other build `sampled` is what it was given.

import { createSignal } from "solid-js";
import type { Row } from "@pill/sync";
import { REVIEW, samplePaired, setSamplePaired } from "../../kit/pieces";
import type { Setup } from "../live";
import { squash } from "../../home/installedHarnesses";
import { str } from "../../ui";

const [signedIn, setSignedIn] = createSignal<readonly string[]>([], { ownedWrite: true });
const [relay, setRelay] = createSignal(false, { ownedWrite: true });
export const sampleSignIn = (harness: string): void => void setSignedIn((x) => (x.includes(harness) ? x : [...x, harness]));
export const sampleRelay = (on: boolean): void => void setRelay(on);
export function clearSamples(): void {
  setSignedIn([]);
  setRelay(false);
  setSamplePaired(null);
}

export function sampled(s: Setup): Setup {
  if (!REVIEW) return s;
  const signed = (h: string) => signedIn().some((x) => squash(x) === squash(h));
  const rowOf = (h: string): Row | undefined => s.rowOf(h) ?? (signed(h) ? ({ id: `sample-${h}`, kind: "harness", name: h, state: "ready" } as unknown as Row) : undefined);
  const extra = () => signedIn().filter((h) => !s.rowOf(h)).map((h) => rowOf(h)!);
  const added = () => [...s.added(), ...extra()];
  const isReady = (h: string) => signed(h) || s.isReady(h);
  const ready = () => added().filter((r) => isReady(str(r.name)));
  const conn = () => (relay() ? { ...s.conn(), relayOn: true, relayKeyed: true, relayReady: true } : s.conn());
  return {
    ...s,
    rowOf,
    added,
    isReady,
    ready,
    conn,
    relay: () => (relay() ? { word: "Connected", tone: "ok" } : s.relay()),
    installed: () => s.installed().filter((i) => !signed(i.harness)),
    unready: () => s.unready().filter((h) => !signed(h)),
    signInHarnesses: () => s.signInHarnesses().filter((h) => !signed(h)),
    done: () => ({ ...s.done(), harnesses: ready().length > 0, devices: s.others().length > 0 }),
  };
}
export { samplePaired };
