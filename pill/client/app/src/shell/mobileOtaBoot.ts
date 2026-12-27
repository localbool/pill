// Boot confirmation for the mobile app's signed UI update: kept apart from `mobileOta.ts` so the first screen's bundle
// does not pull in the prompt state machine, dictation phase, or toast helpers.

import { getPlatform, isConnectOnly } from "../platform";

let confirmed = false;

/**
 * Tells the app that these screens started, once: a new update not confirmed within 30 seconds is taken back. Said only
 * once they are drawn, by the app's frame or by the sign-in page (a phone not paired yet draws no frame, and its update
 * is as good). Never sooner, by a clock or by the modules having loaded: confirmed, the app no longer takes it back, and
 * one that then fails to draw would leave no way out.
 */
export function confirmMobileOtaBoot(): void {
  if (confirmed || !isConnectOnly()) return;
  confirmed = true;
  void getPlatform().otaConfirmBoot().catch(() => {});
}
