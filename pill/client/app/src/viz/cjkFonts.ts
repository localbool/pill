// The fonts of a page that is not the app's own document (a View's frame, an HTML view, a canvas), where the app's
// `--u-tail` cannot be read: the same tails as `appearance/appearance.css` says for each Chinese, held to it by
// `test/i18n-wave-i6.test.mjs`. English has none here: each such page keeps the list it always had.
// Says nothing of which language the app speaks (its caller does), so a frame's own code never brings the words in.

import type { LazyLocale, SupportedLocale } from "../i18n/types";

export const CJK_TAILS: Readonly<Record<LazyLocale, { sans: string; mono: string }>> = {
  "zh-CN": {
    sans: 'ui-sans-serif, "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif',
    mono: 'ui-monospace, "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", monospace',
  },
  "zh-TW": {
    sans: 'ui-sans-serif, "PingFang TC", "Microsoft JhengHei UI", "Microsoft JhengHei", sans-serif',
    mono: 'ui-monospace, "PingFang TC", "Microsoft JhengHei UI", "Microsoft JhengHei", monospace',
  },
};

/** What a font list ends with in a Chinese, or null in English. */
export const cjkTail = (locale: SupportedLocale): { sans: string; mono: string } | null => (locale === "en" ? null : CJK_TAILS[locale]);

/** A text's own language as a font list needs it: the tail of the script it is written in (`scriptLangForText`). */
export const tailOfLang = (lang: string | undefined): { sans: string; mono: string } | null => (lang === "zh-Hans" ? CJK_TAILS["zh-CN"] : lang === "zh-Hant" ? CJK_TAILS["zh-TW"] : null);
