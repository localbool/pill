// The `lang` a body people or agents wrote carries (ux-and-typography 4): a deliverable's document, its Markdown, an
// HTML view. Chinese is `zh-Hans` or `zh-Hant` by its own characters; anything else is `""`, drawn as in English inside a
// Chinese app. None at all (no attribute) while the hub does not offer the app's languages, so a page is as it was.

import { hasFeature } from "../features";
import { scriptLangForText } from "../i18n/detect";
import { activeLocale } from "../i18n/store";

export const bodyLang = (text: string | null | undefined): "zh-Hans" | "zh-Hant" | "" | undefined => (hasFeature("i18n_chinese") ? scriptLangForText(text ?? "", activeLocale()) : undefined);

/** How much of an HTML page is looked at for its words. */
const HTML_LOOKED_AT = 200_000;
const UNDRAWN = /^(script|style)(?![\w-])/i;
const UNDRAWN_ENDS = { script: /<\/script\s*>/gi, style: /<\/style\s*>/gi };

/**
 * An HTML page's own words, for its language: no tag, style or script. One pass, so a page of nothing but `<` costs what
 * its length does: each search starts where the last one ended, and one that finds nothing is the last.
 */
export function htmlWords(html: string): string {
  const page = html.slice(0, HTML_LOOKED_AT);
  const out: string[] = [];
  let at = 0;
  for (;;) {
    const open = page.indexOf("<", at);
    // A `<` nothing closes is words, as the rest is.
    const shut = open < 0 ? -1 : page.indexOf(">", open);
    if (shut < 0) return out.concat(page.slice(at)).join("");
    out.push(page.slice(at, open), " ");
    at = shut + 1;
    const undrawn = UNDRAWN.exec(page.slice(open + 1, open + 9))?.[1]!.toLowerCase() as keyof typeof UNDRAWN_ENDS | undefined;
    if (!undrawn) continue;
    const ends = UNDRAWN_ENDS[undrawn];
    ends.lastIndex = at;
    // One never closed is the rest of the page, as a browser reads it.
    if (!ends.test(page)) return out.join("");
    at = ends.lastIndex;
  }
}

/** `bodyLang` for an HTML page: it is not read at all while the hub does not offer the app's languages. */
export const htmlLang = (html: string): ReturnType<typeof bodyLang> => (hasFeature("i18n_chinese") ? bodyLang(htmlWords(html)) : undefined);
