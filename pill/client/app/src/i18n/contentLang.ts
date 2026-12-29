// The `lang` of what a person or an agent wrote, for the element that draws it. None on a hub that does not offer the
// app's languages (`i18n_chinese`): design/cjk.css sets Chinese by its `lang`, and there every page is as it always was.

import { htmlLangFor, scriptLangForText } from "./detect";
import { chineseOffered } from "./offered";
import { activeLocale } from "./store";

/** The script `text` is written in: Chinese by its own, `""` for anything else; undefined where languages are not offered. */
export const contentLang = (text: string): "zh-Hans" | "zh-Hant" | "" | undefined => (chineseOffered() ? scriptLangForText(text, activeLocale()) : undefined);

/** The app's own words inside an element that carries a `contentLang`. */
export const ownWordsLang = (): string | undefined => (chineseOffered() ? htmlLangFor(activeLocale()) : undefined);
