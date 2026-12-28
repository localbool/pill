// The `lang` the body of a message or of Markdown prose carries, so its type is its own script's and not the app's
// (`design/cjk.css`). None where the hub does not offer the app's languages: every text is drawn as it always was.

import { scriptLangForText } from "../i18n/detect";
import { chineseOffered } from "../i18n/offered";
import { activeLocale } from "../i18n/store";
import type { SupportedLocale } from "../i18n/types";

/** As much of a text as `scriptLangForText` reads. */
const LOOKED_AT = 4000;

const langIn = (text: string, locale: SupportedLocale): string | undefined => scriptLangForText(text, locale) || (locale === "en" ? undefined : "");

/**
 * `zh-Hans` or `zh-Hant` for Chinese, `""` for anything else where the app speaks Chinese. Undefined, so no attribute at
 * all, for anything else in an English app, and for every text where the languages are not offered. Reads the app's
 * language and what the hub offers, both signals.
 */
export const bodyLang = (text: string): string | undefined => (chineseOffered() ? langIn(text, activeLocale()) : undefined);

/**
 * `bodyLang` for one text that streams in, asked again as it grows: read again only while what it reads of it changes,
 * so never past its first `LOOKED_AT` characters.
 */
export function bodyLangs(): (text: string) => string | undefined {
  let head: string | undefined;
  let locale: SupportedLocale | undefined;
  let lang: string | undefined;
  return (text) => {
    if (!chineseOffered()) return undefined;
    const now = activeLocale();
    const seen = text.slice(0, LOOKED_AT);
    if (seen !== head || now !== locale) {
      head = seen;
      locale = now;
      lang = langIn(seen, now);
    }
    return lang;
  };
}
