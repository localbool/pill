// The app's words for a page that is not the app: no store, no storage, no signal, and nothing of the member's
// (secrets.pill.link, whose bundle may hold no storage at all, `test/secret-bundle.test.mjs`). Where its build offers the
// app's languages, such a page speaks its device's for as long as it is open:
//
//   const locale = resolveStaticLocale(offered);
//   const t = staticWords(locale, secretForm, own);   // `own`: that namespace from `catalogs/zh-…`, none in English
//   t("sent.count", { n: 3 });
//
// What is drawn both there and in the app takes its words with `spokenWords`: the page says once whose they are
// (`speakWith`), the app its own as they stand (`t.ts`), and until either has they are English.
//
// It brings the catalogs it names and no more. `t.ts` fills its words through here too, so both are spaced alike.
// `test/i18n-standalone.test.mjs` holds what it imports.

import { deviceLanguages, resolveLocale } from "./detect";
import { filled } from "./spacing";
import type { Catalog, Param, SupportedLocale, Translated } from "./types";

/**
 * The language a page with no member speaks: the first of the device's the app is written in, else English. `offered`:
 * whether the page offers the app's languages at all. It has no hub to ask (`feat:i18n_chinese`), so it says so itself,
 * and one that does not is English whatever the device speaks.
 */
export const resolveStaticLocale = (offered: boolean, languages: readonly string[] = deviceLanguages()): SupportedLocale => (offered ? resolveLocale(null, languages) : "en");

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

/** The language spoken now, and its own words for a namespace: none in English, or where it has none. */
export interface Spoken {
  locale: SupportedLocale;
  own(namespace: string): Catalog | undefined;
}
const ENGLISH: Spoken = { locale: "en", own: () => undefined };
let spoken: () => Spoken = () => ENGLISH;
/** Says whose words `spokenWords` gives: a page's once, as it starts; the app's read each time, so they follow a switch. */
export const speakWith = (read: () => Spoken): void => void (spoken = read);

/** `staticWords` of a namespace, in the language spoken as each is said. */
export function spokenWords<const C extends Catalog>(namespace: string, english: C): (key: Extract<keyof C, string>, params?: Readonly<Record<string, Param>>) => string {
  return (key, params) => {
    const { locale, own } = spoken();
    return staticWords(locale, english, own(namespace) as Translated<C> | undefined)(key, params);
  };
}
