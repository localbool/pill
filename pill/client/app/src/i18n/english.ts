// The English words, one namespace at a time: each comes with the screens that say it, never all of them with the first
// one (`test/boot-budget.test.mjs` holds what that weighs). A file that says `t("settings.…")` imports
// `i18n/catalogs/en/settings` itself; `test/i18n-integrity.test.mjs` asks for the line where it is missing.

import type { Catalog } from "./types";

const held = new Map<string, Catalog>();

/** Says a namespace's English words, once, as its file is read. */
export function english<const C extends Catalog>(namespace: string, words: C): C {
  held.set(namespace, words);
  return words;
}

export const englishOf = (namespace: string): Catalog | undefined => held.get(namespace);
