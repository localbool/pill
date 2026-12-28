// The iOS / Android app's signed UI update on this device: its state as the app says it (`platform`, the `ota*`
// methods), the offer of a staged one each time the app is opened (`mobileOtaLogic.ts`), and what its window (`MobileOtaModal.tsx`) and
// Settings (`settings/MobileOtaSection.tsx`) ask for. Nothing runs in a browser or the desktop app.

import { createSignal } from "solid-js";
import { phase as dictation } from "../dictation/record";
import "../i18n/catalogs/en/panels";
import { t } from "../i18n/t";
import { toast } from "../kit/Toast";
import { getPlatform, isConnectOnly } from "../platform";
import type { OtaState } from "../platform";
import { otaOff } from "../platform/web";
import { status } from "../sync";
import { NO_PROMPT, makeOtaHold, makeOtaPrompter, otaWait, resetLoss } from "./mobileOtaLogic";
import type { OtaPrompt } from "./mobileOtaLogic";
import { unsavedKinds } from "./unsaved";
import type { Unsaved } from "./unsaved";
import { whatsNewHeld } from "./whatsNewState";

const [live, setLive] = createSignal<OtaState>(otaOff(), { ownedWrite: true });
/** A state put up by hand, for the tests and the screenshots (`__pill.showMobileOta`). */
const [shown, setShown] = createSignal<OtaState | null>(null, { ownedWrite: true });
const [prompt, setPrompt] = createSignal<OtaPrompt>(NO_PROMPT, { ownedWrite: true });
const [waiting, setWaiting] = createSignal<Unsaved | null>(null, { ownedWrite: true });

/** How the app's screens stand now. */
export const otaState = (): OtaState => shown() ?? live();
/** The staged update the window offers, and how taking it stands. */
export const otaPrompt = prompt;
/** Update was pressed while the page held something it would lose: why, until it no longer does. */
export const otaWaiting = waiting;

/** Whether the app's frame is out of reach (the first sync's screen, the App lock): the window's host says. */
let paused: () => boolean = () => false;
/** The state put up by hand is offered at once, whatever the page is doing. */
let byHand = false;

const later = (fn: () => void, ms: number): (() => void) => {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
};

/** Why an update waits, by what the hub's own update waits on (`Update.tsx`): `unsaved.ts`, and commands not answered. */
const wait = (): Unsaved | null => otaWait(unsavedKinds(), status()?.waiting ?? 0);
const hold = makeOtaHold({ wait, changed: setWaiting, later });

const newPrompter = () =>
  makeOtaPrompter({
    held: () => !byHand && (paused() || dictation() !== "idle" || whatsNewHeld() !== null || wait() !== null),
    apply: () => getPlatform().otaApplyStaged(),
    changed: setPrompt,
    lost: () => void toast({ text: t("panels.ota.failed"), icon: "i-fault" }),
    later,
  });
let prompter = newPrompter();

/** How many states were heard: an answer asked for before a newer one came says nothing. */
let heardN = 0;
function hear(state: OtaState): void {
  heardN++;
  setLive(state);
  if (!byHand) prompter.heard(state);
}

/** Follows the app's update from now on: undone by what it returns. */
export function followMobileOta(isPaused: () => boolean): () => void {
  paused = isPaused;
  const stop = () => {
    prompter.stop();
    hold.stop();
  };
  if (!isConnectOnly()) return stop;
  const off = getPlatform().onOtaStateChanged(hear);
  // Opened again: put away and brought back, never something that lay over it a moment (Control Center, a system sheet).
  const offOpened = getPlatform().onResume((how) => how?.fromBackground !== false && prompter.opened());
  void readMobileOta();
  return () => {
    off();
    offOpened();
    stop();
  };
}

/** Reads the state again (Settings opened). */
export async function readMobileOta(): Promise<void> {
  if (!isConnectOnly()) return;
  const n = heardN;
  const state = await getPlatform().otaGetState();
  if (n === heardN) hear(state);
}

/** Looks for an update now, downloads it and stages it. */
export async function checkMobileOta(): Promise<void> {
  if (isConnectOnly()) hear(await getPlatform().otaCheckNow());
}

/** Why Update waited is the answer to that press: taken back as the member turns to something else. */
export function forgetMobileOtaWait(): void {
  hold.stop();
  setWaiting(null);
}

export function dismissMobileOta(): void {
  forgetMobileOtaWait();
  prompter.dismiss();
}
/** Takes the staged update, from the window or from Settings: never while that would lose something (`otaWaiting`). */
export async function updateMobileOta(): Promise<void> {
  if (!hold.refuses()) await prompter.update();
}

/** What going back would lose now, for Settings to ask about first; "" when nothing. */
export const mobileOtaResetLoss = (): string => resetLoss(unsavedKinds());
/**
 * Back to the screens that came with the app; false when it did not take. The page loads again. Never held: it is the
 * way out of an update that draws but does not work.
 */
export const resetMobileOta = async (): Promise<boolean> => (await getPlatform().otaRollbackToBundled()).rolledBack;

export { confirmMobileOtaBoot } from "./mobileOtaBoot";

/**
 * Puts a state up by hand, as an app just opened that met it (`__pill.showMobileOta`), or takes it down (null): what a mock
 * leaves out is an app that takes updates and runs the screens it came with.
 */
export function showMobileOta(mock: Partial<OtaState> | null): void {
  prompter.stop();
  forgetMobileOtaWait();
  byHand = mock !== null;
  const state = mock ? { ...otaOff(), enabled: true, ...mock } : null;
  setShown(state);
  setPrompt(NO_PROMPT);
  prompter = newPrompter();
  prompter.heard(state ?? live());
}
