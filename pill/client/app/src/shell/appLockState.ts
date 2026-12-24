// Whether the App lock is up, as a leaf: the shell's runtime (`BridgeRuntime.tsx`) writes it, and anything that only
// asks (a mic, the app's frame) reads it here, so asking never imports the shell's runtime and the whole graph behind it
// (a mic imported from Settings would otherwise sit in an import cycle with Settings, which runs code as it loads).

import { createSignal } from "solid-js";
import type { AppLockState } from "../platform/bridgeRuntime";

const [lockState, setLockState] = createSignal<AppLockState>({ locked: false, failed: false, busy: false }, { ownedWrite: true });

/** The App lock's state as the shell's runtime last set it (`setLockState`, imported by `shell/BridgeRuntime.tsx` alone: `test/module-init-cycles.test.mjs` holds it so). */
export { lockState, setLockState };

/** Whether the App lock is up: the app's frame is out of reach (`inert`) while it is. */
export const appLocked = (): boolean => lockState().locked;
