// Where Pill's AppImage stands in the applications menu, as its shell last said (`appImageShell.ts`): one signal for
// the card on Home, Settings' section, the Updates page and the updater, which waits while the file is moved. A leaf,
// and all the first screen carries of it.

import { createSignal } from "solid-js";
import { hasFeature } from "../features";
import type { AppImageState } from "./desktopAppImage";

const [state, setState] = createSignal<AppImageState | null>(null, { ownedWrite: true });
export const setAppImage = (said: AppImageState): void => void setState(() => said);

/** Where it stands; null anywhere but in the AppImage, and on a hub that does not offer this. */
export const appImage = (): AppImageState | null => (hasFeature("linux_appimage_integration") ? state() : null);

/**
 * An add pressed here ends in a restart, unless something turns up that it would interrupt: no update of the app begins
 * by itself meanwhile, which would take the restart's place (`Update.tsx`).
 */
const [restartSoon, setRestartSoon] = createSignal(false, { ownedWrite: true });
export { restartSoon, setRestartSoon };
