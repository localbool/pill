// What a turn waiting on its cloud sandbox says (`Thread.sandbox_status`, told by `hub.sandbox_status`): the thread's
// live end, the Desk's line and the sidebar's mark all read it here. Pure.

import { t } from "../i18n/t";
import "../i18n/catalogs/en/composer";
import type { Key } from "../i18n/types";

/** The words for each way a sandbox is made ready; one this app does not know says nothing. */
export const SANDBOX_WORDS: Record<string, string> = { starting: "Starting cloud sandbox", waking: "Waking cloud sandbox", updating: "Updating cloud sandbox" };

/** The same in the language the app speaks, by its key. */
const SAYS = { starting: "composer.wait.starting", waking: "composer.wait.waking", updating: "composer.wait.updating" } as const satisfies Record<string, Key>;

/** `raw` (the row's `sandbox_status`) in words; "" when no sandbox is waited on. */
export function sandboxStatusTitle(raw: unknown): string {
  return typeof raw === "string" && Object.hasOwn(SAYS, raw) ? t(SAYS[raw as keyof typeof SAYS]) : "";
}

/**
 * Those words where there is room for more (the thread's live end, a sidebar row's tooltip): an update can hold a turn
 * for minutes, so it says so. The Desk's one line keeps `sandboxStatusTitle`.
 */
export function sandboxStatusLine(raw: unknown): string {
  return raw === "updating" ? t("composer.wait.updatingLong") : sandboxStatusTitle(raw);
}

/** The icon beside those words. */
export function sandboxStatusIcon(raw: unknown): "i-dl" | "i-cloud" {
  return raw === "updating" ? "i-dl" : "i-cloud";
}
