import type { AppImageState } from "./desktopAppImage";

/** A copy, or a restart, that is under way: an update of the app waits for it, as it waits for an update. */
export const appImageMoving = (s: Pick<AppImageState, "state"> | null | undefined): boolean => s?.state === "adding" || s?.state === "restarting";
