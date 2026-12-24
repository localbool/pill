import { drawer, phone, place } from "../route";
import { footsUp } from "../kit/PhoneFoot";
import { dockState } from "./dock";

/**
 * Whether the phone's dock is on screen, as one leaf the dock and the update notices both read: on the phone, on a
 * screen that keeps it (`dock.ts`), or with the root list up; never while a flow's own foot is up (K20, ruling 9,
 * `kit/PhoneFoot`). A leaf so `Update.tsx` can read it without reaching `Dock.tsx`, which reaches the sidebar.
 */
export const dockOn = (): boolean => phone() && dockState(place(), phone() && drawer()).shown && footsUp() === 0;
