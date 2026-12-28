// A batch's line under a toast's title, `<first> and N more`, with its count always in view: a toast's subtitle is cut
// after two lines, and a long first title (a notice's whole opening line) took both, the count cut off with its end.
// Pure, with no page.

import { t } from "../i18n/t";

/** The most of the first title kept, in columns: with `… and 99 more` after it, inside two lines of the narrowest toast. */
export const FIRST_MOST = 56;

/** Drawn about two letters wide: Chinese, Japanese and Korean letters, and emoji. */
const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}]/u;

/** `first` and how many more there are, a long first title cut at a word. */
export function andMore(first: string, more: number): string {
  return t("common.kit.andMore", { first: short(first), n: String(more) });
}

function short(title: string): string {
  const chars = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(title.slice(0, FIRST_MOST * 8))].map((s) => s.segment);
  let wide = 0;
  let at = 0;
  while (at < chars.length && wide + (WIDE.test(chars[at]!) ? 2 : 1) <= FIRST_MOST) wide += WIDE.test(chars[at++]!) ? 2 : 1;
  if (at === chars.length) return title;
  const kept = chars.slice(0, at);
  // Back to the last whole word, unless that leaves too little of it (one long word, a language with no spaces).
  if (!/\s/.test(chars[at]!)) {
    const gap = kept.lastIndexOf(" ");
    if (gap >= at / 2) kept.length = gap;
  }
  // Never ends on a mark that opened or joined what was cut (`live —…`, `pill/ (…`).
  return `${kept.join("").replace(/[\s\p{Pd}\p{Ps}\p{Pi},:;]+$/u, "")}…`;
}
