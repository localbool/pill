// When the iOS / Android app offers its signed UI update, and what its words are, with no page and no bridge: tested in
// `mobileOtaLogic.test.mjs`. `mobileOta.ts` runs it on the device; `MobileOtaModal.tsx` and Settings draw it.
//
// Download first: an update is offered once it is staged (downloaded, checked, unpacked), never while the app looks for
// one or downloads it. Put off with Later, it stays away until the app is opened again: started, or brought back from the
// background. That is kept in memory and nowhere else. No version and no notes are ever said of it: those come with the
// hub's own update and its What's new.

import "../i18n/catalogs/en/panels";
import { t } from "../i18n/t";
import type { OtaStagedInfo, OtaState } from "../platform/types";
import type { Unsaved } from "./unsaved";

/** How often a staged update that waits for the member (typing, dictating, another window open) is tried again. */
export const OTA_RETRY_MS = 1_000;
/** How long the swap may take to answer before it is said to have failed. The app's own watchdog is 30 s. */
export const OTA_APPLY_MOST_MS = 10_000;

/** What the window shows: nothing (`staged` null), or a staged update and how taking it stands. */
export interface OtaPrompt {
  staged: OtaStagedInfo | null;
  phase: "idle" | "applying" | "failed";
}
export const NO_PROMPT: OtaPrompt = { staged: null, phase: "idle" };

export interface OtaPromptDeps {
  /** Whether the member is in the middle of something the window would interrupt. */
  held(): boolean;
  apply(): Promise<{ applied: boolean }>;
  changed(prompt: OtaPrompt): void;
  /** The swap failed and nothing is staged any more: the window goes, so this says why. */
  lost(): void;
  /** Runs `fn` after `ms`; undone by what it returns. */
  later(fn: () => void, ms: number): () => void;
}

export interface OtaPrompter {
  /** The state the device says now. */
  heard(state: OtaState): void;
  /** Later: away until the app is opened again. */
  dismiss(): void;
  /** The app was opened again, back from the background: what was put off is offered again. */
  opened(): void;
  /** Takes the staged update, from the window or from Settings. */
  update(): Promise<void>;
  stop(): void;
}

/** The offer of the staged update, each time the app is opened. */
export function makeOtaPrompter(deps: OtaPromptDeps): OtaPrompter {
  let staged: OtaStagedInfo | null = null;
  let checking = false;
  let up = false;
  let dismissed = false;
  let phase: OtaPrompt["phase"] = "idle";
  let cancel: (() => void) | null = null;
  /** What the device said while the swap was out: read if it fails. */
  let missed: OtaState | null = null;

  const say = () => deps.changed({ staged: up ? staged : null, phase });
  const rest = () => {
    cancel?.();
    cancel = null;
  };
  const offer = (): void => {
    rest();
    if (up || dismissed || !staged || checking || phase === "applying") return;
    if (deps.held()) {
      cancel = deps.later(offer, OTA_RETRY_MS);
      return;
    }
    up = true;
    say();
  };

  const heard = (state: OtaState): void => {
    // Being swapped in: the app says it is staged no more just before it loads it.
    if (phase === "applying") return void (missed = state);
    const next = state.enabled ? state.staged : null;
    if (next?.version !== staged?.version) phase = "idle";
    staged = next;
    checking = state.checking;
    if (!staged) up = false;
    say();
    offer();
  };

  return {
    heard,
    dismiss() {
      if (phase === "applying") return;
      dismissed = true;
      up = false;
      phase = "idle";
      rest();
      say();
    },
    opened() {
      dismissed = false;
      offer();
    },
    async update() {
      if (phase === "applying" || !staged) return;
      phase = "applying";
      missed = null;
      rest();
      say();
      let stopClock = () => {};
      const slow = new Promise<{ applied: boolean }>((none) => (stopClock = deps.later(() => none({ applied: false }), OTA_APPLY_MOST_MS)));
      const { applied } = await Promise.race([Promise.resolve().then(deps.apply), slow]).catch(() => ({ applied: false }));
      stopClock();
      // Taken: the new screens are loading over this page.
      if (applied) return;
      phase = "failed";
      say();
      const state = missed;
      missed = null;
      if (!state) return;
      heard(state);
      if (!staged) deps.lost();
    },
    stop: rest,
  };
}

/**
 * Why Update waits, or null: what loading the page again would lose, or a command the hub has not answered. What waits
 * for the person is said before what ends by itself: "Still sending" of a failed message would never come true.
 */
export const otaWait = (kinds: ReadonlySet<Unsaved>, unanswered: number): Unsaved | null =>
  kinds.has("unsent") ? "unsent" : kinds.has("edit") ? "edit" : kinds.has("sending") || unanswered > 0 ? "sending" : null;
/** Each in words, in the app's language as it is read. */
export const OTA_WAIT_WORDS: Readonly<Record<Unsaved, string>> = {
  get sending() {
    return t("panels.ota.wait.sending");
  },
  get unsent() {
    return t("panels.ota.wait.unsent");
  },
  get edit() {
    return t("panels.ota.wait.edit");
  },
};

/**
 * What Reset would lose, asked about before it; "" when nothing is, and it goes at once. A command not answered is never
 * among it: it is kept on the device and sent again, and Reset is the way out of an update that cannot reach its hub.
 */
export function resetLoss(kinds: ReadonlySet<Unsaved>): string {
  const out = kinds.has("sending") || kinds.has("unsent");
  if (kinds.has("edit")) return t(out ? "panels.ota.loss.both" : "panels.ota.loss.edit");
  return kinds.has("unsent") ? t("panels.ota.loss.unsent") : out ? t("panels.ota.loss.sending") : "";
}

export interface OtaHoldDeps {
  /** Why Update waits now; null when it need not. */
  wait(): Unsaved | null;
  /** Why a press was refused, as it stands; null once it no longer is. */
  changed(why: Unsaved | null): void;
  later(fn: () => void, ms: number): () => void;
}

/**
 * Update loads the page again. Pressed while that would lose something, it does not run: the press is answered with
 * why, kept true while it lasts, and taken back by itself once nothing is held any more.
 */
export function makeOtaHold(deps: OtaHoldDeps): { refuses(): boolean; stop(): void } {
  let cancel: (() => void) | null = null;
  const stop = () => {
    cancel?.();
    cancel = null;
  };
  const look = (): boolean => {
    stop();
    const why = deps.wait();
    if (why) cancel = deps.later(look, OTA_RETRY_MS);
    deps.changed(why);
    return why !== null;
  };
  return { refuses: look, stop };
}

/** How the app's screens stand, for Settings' Status row: never a version. A fault is said in the fault colour. */
export function otaStatus(state: OtaState, busy = false): { words: string; fault: boolean } {
  if (busy || state.checking) return { words: t("panels.ota.checking"), fault: false };
  if (state.staged) return { words: t("panels.ota.available"), fault: false };
  if (state.lastError) return { words: t("panels.ota.checkFailed"), fault: true };
  if (state.rolledBackFrom) return { words: t("panels.ota.rolledBack"), fault: true };
  return state.lastCheckedAt === null ? { words: t("panels.ota.notChecked"), fault: false } : { words: t("panels.ota.upToDate"), fault: false };
}
