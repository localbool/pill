// Home's card for Pill's AppImage and what is said once after its restart (`AppImagePrompt.tsx`), from a chunk of their
// own: fetched only where Pill runs from its own AppImage, and once the first sync has settled, so no launch waits on
// them. This is the first screen's part of it.

import { Show, createEffect, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { firstStepsStand } from "../home/GettingStarted";
import { later, nothing } from "../kit/later";
import { appImage } from "./appImage";
import { syncSettled, useSteady } from "./hub";

const AppImagePrompt = later(() => import("./AppImagePrompt"), "AppImagePrompt", nothing);
const AppImageNotice = later(() => import("./AppImagePrompt"), "AppImageNotice", nothing);

/** Whether the shell has the bridge at all: what it is, and says, is read where it is followed (`appImageShell.ts`). */
const bridged = (): boolean => {
  const w = globalThis as { __PILL_DESKTOP__?: { appimage?: unknown }; __PILL_TEST__?: unknown; __PILL_TEST_APPIMAGE__?: unknown };
  try {
    return !!(w.__PILL_DESKTOP__?.appimage ?? (w.__PILL_TEST__ === true && w.__PILL_TEST_APPIMAGE__));
  } catch {
    return false;
  }
};

/** Once wanted, for as long as this page lasts: back on Home, the card is there with the rest of it. */
const [wanted, setWanted] = createSignal(false, { ownedWrite: true });

/** Follows the shell, and says what a restart came to. The app's frame mounts it once. */
export function AppImageSaid(): JSX.Element {
  if (bridged()) void import("./appImageShell").then((m) => m.followAppImage()).catch(() => undefined);
  const steady = useSteady(syncSettled);
  createEffect(
    () => !!appImage() && steady(),
    (now) => void (now && setWanted(true)),
  );
  return (
    <Show when={wanted()}>
      <AppImageNotice />
    </Show>
  );
}

/** The card, where Home draws it: under "Set up Pill", so only once that stands whole and moves it no more. */
export function AppImageCard(props: { compact?: boolean } = {}): JSX.Element {
  return (
    <Show when={wanted() && firstStepsStand()}>
      <AppImagePrompt compact={props.compact} />
    </Show>
  );
}
