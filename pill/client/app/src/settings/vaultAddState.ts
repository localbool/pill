// Adding a vault entry, asked for from anywhere (the ⌘K palette, the composer's `/vault`): what was asked, for the one
// sheet the app's frame mounts (`VaultAdd.tsx`, fetched after the first screen).

import { createSignal } from "solid-js";
import type { ComposerHold } from "../thread/composerHold";

/** Open while set: with the composer it was opened from, or none. */
const [asked, setAsked] = createSignal<{ hold: ComposerHold | null } | null>(null, { ownedWrite: true });
export { asked, setAsked };

/**
 * Opens the sheet over the screen shown. `hold`: the composer what is saved goes into. Asked for again while it is open
 * (⌘K works over it), it stays as it was opened: what is typed in it, and the composer it goes into.
 */
export const openVaultAdd = (hold: ComposerHold | null): void => void setAsked((now) => now ?? { hold });
