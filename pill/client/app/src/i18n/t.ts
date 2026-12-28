// The app's words: `t("settings.language.name")`, in the language it speaks now. A signal is read, so what is drawn with
// it follows a switch; a string kept outside of what is drawn does not. The key is checked against the English words,
// and so is every `{placeholder}` it must be given.
//
// The file that says a namespace's words imports them (`import "./i18n/catalogs/en/settings";`); `common` is here.

import "./catalogs/en/common";
import { wordsOf } from "./catalogs";
import { saidIn } from "./current";
import { NATIVE_NAME } from "./detect";
import { englishOf } from "./english";
import { formatMessage, speakWith } from "./standalone";
import { activeLocale } from "./store";
import type { Key, Param, ParamsOf, SupportedLocale } from "./types";

// What a page of its own draws too (the secret form) is said here in the app's language, read as each word is.
speakWith(() => {
  const locale = saidIn(activeLocale);
  return { locale, own: (namespace) => wordsOf(locale, namespace) };
});

/** `t` in a language named, for words said apart from what is drawn. One whose words are not in answers in English. */
export function tIn<K extends Key>(locale: SupportedLocale, key: K, ...[params]: ParamsOf<K>): string {
  const dot = key.indexOf(".");
  const namespace = key.slice(0, dot);
  const word = key.slice(dot + 1);
  const own = wordsOf(locale, namespace)?.[word];
  const words = own ?? englishOf(namespace)?.[word];
  if (words === undefined) {
    // Its namespace was not imported by the file that says it: seen at once, and never a page that does not draw.
    console.error(`No words for ${key}: import i18n/catalogs/en/${namespace} where it is said`);
    return key;
  }
  return params ? formatMessage(words, params as Record<string, Param>, own === undefined ? "en" : locale) : words;
}

export const t = <K extends Key>(key: K, ...params: ParamsOf<K>): string => tIn(saidIn(activeLocale), key, ...params);

/** A language as a list names it: its own name in its own script, whatever the app speaks. */
export const formatLocaleLabel = (locale: SupportedLocale): string => NATIVE_NAME[locale];
