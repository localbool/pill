// The app's words for a page that is not the app: no store, no storage, no signal, and nothing of the member's
// (secrets.pill.link, whose bundle may hold no storage at all, `test/secret-bundle.test.mjs`). Such a page speaks its
// device's language for as long as it is open:
//
//   const locale = resolveStaticLocale();
//   const t = staticWords(locale, secretForm, own);   // `own`: that namespace from `catalogs/zh-…`, none in English
//   t("sent.count", { n: 3 });
//
// It brings the catalogs it names and no more. `t.ts` fills its words through here too, so both are spaced alike.
// `test/i18n-standalone.test.mjs` holds what it imports.

import { deviceLanguages, resolveLocale } from "./detect";
import { filled } from "./spacing";
import type { Catalog, Param, SupportedLocale, Translated } from "./types";

/** The language a page with no member speaks: the first of the device's the app is written in, else English. */
export const resolveStaticLocale = (languages: readonly string[] = deviceLanguages()): SupportedLocale => resolveLocale(null, languages);

/** `words`, which are in `locale`, with their `{placeholders}` filled: a number as that language writes it. */
export function formatMessage(words: string, params: Readonly<Record<string, Param>>, locale: SupportedLocale): string {
  const values: Record<string, string> = {};
  for (const [name, value] of Object.entries(params)) values[name] = typeof value === "number" ? value.toLocaleString(locale === "en" ? "en-US" : locale) : value;
  return filled(words, values, locale !== "en");
}

/** One namespace's words in `locale`, each by its key. A key `own` lacks, or no `own` at all, is said in English. */
export function staticWords<const C extends Catalog>(locale: SupportedLocale, english: C, own?: Translated<C> | null): (key: Extract<keyof C, string>, params?: Readonly<Record<string, Param>>) => string {
  return (key, params) => {
    const said = locale === "en" ? undefined : own?.[key];
    const words = said ?? english[key]!;
    return params ? formatMessage(words, params, said === undefined ? "en" : locale) : words;
  };
}
