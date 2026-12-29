// Whether a View may be made with kit 3 (the workbench kit): on a hub that offers it. A leaf that imports nothing of the
// app, so what words a View's briefs (`briefs.ts`) is read with no engine behind it: `features.ts`, which holds the hub's
// word, tells it here as it loads.

let offered: () => boolean = () => false;

/** Says how to ask whether the hub offers kit 3; until it is said, it does not. */
export function kit3OfferedBy(ask: () => boolean): void {
  offered = ask;
}

/** Whether the hub this screen is on offers kit 3: read as it is asked, so it follows the hub's next welcome. */
export const kit3Offered = (): boolean => offered();
