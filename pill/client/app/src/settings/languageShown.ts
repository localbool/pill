// What the Language row says is chosen (`Settings.tsx`).

import { formatLocaleLabel } from "../i18n/t";
import type { LocalePref, SupportedLocale } from "../i18n/types";

/**
 * The member's choice. Where its words did not come (`wordsMissing`), none of the list is chosen and the row names the
 * language the page is in: each one is then a change, the one that did not come (asked for again) and the page's own
 * (which lets go of the one that did not) alike.
 */
export const languageShown = (missing: boolean, pref: LocalePref, active: SupportedLocale): { value: LocalePref | ""; none?: string } =>
  missing ? { value: "", none: formatLocaleLabel(active) } : { value: pref };
