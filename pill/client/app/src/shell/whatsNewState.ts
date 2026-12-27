// What this page runs and what it ran before, for What's New (`WhatsNew.tsx`, fetched after the first screen), and what
// counts as a window open over the page. Read as the app starts: the version before an update's reload is taken once and
// cleared, so it is taken here and never by whichever screen comes first.

import { normalizeVersion, stampUpdatedFrom, takeUpdatedFrom } from "./whatsNewLogic";

/** The app version this bundle was built as (`vite.config.ts`), or empty. */
declare const __PILL_APP_VERSION__: string;
const builtAs = typeof __PILL_APP_VERSION__ === "string" ? __PILL_APP_VERSION__ : "";

/** The version this page ran before an update reloaded it: read once, as the app starts, and cleared. */
export const updatedFrom = takeUpdatedFrom();

/** What this page runs: the version it was built as, else the first the hub said it runs. */
let running: string | null = normalizeVersion(builtAs);
export const runningNow = (): string | null => running;
/** Said just before a reload into a newer app (`Update.tsx`, `Updating.tsx`): the page that comes back knows it updated. */
export function stampReload(): void {
  stampUpdatedFrom(running);
}

/**
 * What this page runs, where the build does not say: the first version the hub says it runs, or one the tests give (a
 * demo hub that never looked for a release), so the reload's handoff can be read. The first said is kept.
 */
export function assumeRunning(version: string): void {
  running ??= normalizeVersion(version);
}

/** A window open over the page: a sheet, a confirm, a dialog (`WhatsNew.tsx`, `Update.tsx`, `thread/Composer.tsx`). */
export const MODAL = '[aria-modal="true"], [role="dialog"], [role="alertdialog"], dialog[open]';
