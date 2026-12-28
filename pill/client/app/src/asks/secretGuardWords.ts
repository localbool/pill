// What the guard says of words that look like a secret: over a thread's composer, which every screen has, and in a secret
// part's own answer bar (`secretWords.ts`, the rest of what a secret ask says).

import { t } from "../i18n/t";
import "../i18n/catalogs/en/inbox";

/** The guard's two ways on. */
export const GUARD = {
  get move() { return t("inbox.secret.move"); },
  get asWords() { return t("inbox.secret.asWords"); },
} as const;

/** The guard's sentence over the thread's composer, where words are a message to the thread (Hive, Step 3 ruling). */
export const LOOKS_IN_THREAD = (): string => t("inbox.secret.looksThread");
