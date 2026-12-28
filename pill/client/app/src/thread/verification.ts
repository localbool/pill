// Google asking for Antigravity's account to be verified (`Verify your account to continue.`): the one-time address the
// hub hands the screens that have the thread open (`verification_required`), held here in memory alone until it lapses,
// and what the thread's card offers at each step (`VerificationCard.tsx`).

import { createSignal } from "solid-js";
import type { Row, VerificationRequiredGiven } from "@pill/sync";
import { onHubSwitch } from "../shell/hubSwitch";
import { safeGoogleVerificationActionHref } from "./blocks";

/** The longest an address is held, whatever a hub's clock says: as long as the hub holds one. */
const HELD_MOST_MS = 15 * 60_000;

export interface HeldVerification {
  href: string;
  credentialsCleared: boolean;
}

const [held, setHeld] = createSignal<Readonly<Record<string, HeldVerification>>>({}, { ownedWrite: true });
/** When each thread's was last said to be over, by this device's clock. */
const [over, setOver] = createSignal<Readonly<Record<string, number>>>({}, { ownedWrite: true });
const lapses = new Map<string, ReturnType<typeof setTimeout>>();

function letGo(thread: string): void {
  clearTimeout(lapses.get(thread));
  lapses.delete(thread);
  setHeld((was) => {
    if (!(thread in was)) return was;
    const { [thread]: _gone, ...rest } = was;
    return rest;
  });
}

/** The hub said a thread's account must be verified. Not held where its address is no one's to open, or lapsed already. */
export function heardVerification(v: VerificationRequiredGiven, now = Date.now()): void {
  const href = v.harness === "antigravity" ? safeGoogleVerificationActionHref(v.verification_url) : "";
  const left = Math.min(Number(v.expires_at) - now, HELD_MOST_MS);
  letGo(v.thread);
  if (!href || !(left > 0)) return;
  setHeld((was) => ({ ...was, [v.thread]: { href, credentialsCleared: v.credentials_cleared === true } }));
  lapses.set(v.thread, setTimeout(() => letGo(v.thread), left));
}

/** The hub said a thread's is over: a turn of it completed, or the account was signed in again. */
export function heardVerificationOver(thread: string, now = Date.now()): void {
  letGo(thread);
  setOver((was) => ({ ...was, [thread]: now }));
}

/** The address held for a thread now, if any. */
export const heldVerification = (thread: string): HeldVerification | undefined => held()[thread];
export const verificationOverAt = (thread: string): number => over()[thread] ?? 0;

/** What the member did about one failed turn, kept while its card is drawn again (another screen and back). */
export interface CardDone {
  opened?: boolean;
  /** When they pressed Reconnect here. */
  reconnectAt?: number;
  dismissed?: boolean;
}
const [done, setDone] = createSignal<Readonly<Record<string, CardDone>>>({}, { ownedWrite: true });
export const cardDone = (card: string): CardDone => done()[card] ?? {};
export const markCard = (card: string, what: CardDone): void => void setDone((was) => ({ ...was, [card]: { ...was[card], ...what } }));

onHubSwitch(() => {
  for (const thread of [...lapses.keys()]) letGo(thread);
  setOver({});
  setDone({});
});

type Hears = { onVerificationRequired: (fn: (v: VerificationRequiredGiven) => void) => () => void; onVerificationCleared: (fn: (thread: string) => void) => () => void };
let listening: Hears | null = null;
/** Hears the hub's word of them, once for each engine: before a thread is opened, as the word comes with its pieces. */
export function listenForVerifications(from: Hears): void {
  if (listening === from) return;
  listening = from;
  from.onVerificationRequired((v) => heardVerification(v));
  from.onVerificationCleared((thread) => heardVerificationOver(thread));
}

/**
 * Whether Antigravity's account was signed in again since a turn failed at `failedAt`: its last sign-in ended done and was
 * begun after it, on any device, or the hub said the thread's verification is over once Reconnect was pressed here.
 */
export function reconnectedSince(failedAt: number, account: string, signIns: readonly Row[], reconnectAt = 0, overAt = 0): boolean {
  const again = signIns.some((x) => x.account === account && x.state === "done" && Number((x.started as Row | undefined)?.at ?? 0) > failedAt);
  return again || (reconnectAt > 0 && overAt >= reconnectAt);
}

/**
 * The card's step. `verify`: its address is here to open. `lapsed`: it is not (it ran out, or the hub is older).
 * `return`: the member opened it and is back. `signin`: Reconnect was pressed. `retry`: signed in again.
 */
export type VerifyStep = "verify" | "lapsed" | "return" | "signin" | "retry";
export function verifyStep(f: { href: boolean; opened: boolean; signingIn: boolean; reconnected: boolean }): VerifyStep {
  if (f.reconnected) return "retry";
  if (f.signingIn) return "signin";
  if (f.opened) return "return";
  return f.href ? "verify" : "lapsed";
}
