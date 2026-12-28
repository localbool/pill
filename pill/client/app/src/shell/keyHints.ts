// The app's own shortcuts as a tooltip shows them (`data-tip-keys`, kit/tooltip.ts), on this device's keys. Only one that
// works here: a browser tab keeps ⌘N / Ctrl+N for a window of its own and never hands it to the page.

import { getPlatform } from "../platform";
import { isApplePlatform } from "./newShortcut";

const of = (key: string): string => (isApplePlatform() ? `\u2318${key}` : `Ctrl+${key}`);

export const searchKeys = (): string => of("K");
export const sidebarKeys = (): string => of("\\");

/** Whether ⌘N / Ctrl+N reaches the page: the desktop app, the iOS and iPadOS app, an installed web app. */
const hearsNew = (): boolean => {
  const kind = getPlatform().kind;
  return kind === "desktop" || kind === "ios" || (kind === "web" && typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches);
};

export const newKeys = (): string | undefined => (hearsNew() ? of("N") : undefined);
