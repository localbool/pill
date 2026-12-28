// The `lang` of what a person or an agent wrote, for the element that draws it. None on a hub that does not offer the
// app's languages (`i18n_chinese`): design/cjk.css sets Chinese by its `lang`, and there every page is as it always was.

import { hasFeature } from "../features";
import { htmlLangFor, scriptLangForText } from "./detect";
import { activeLocale } from "./store";

/** Offered by the hub; or spoken already, before the hub has said so again (a start, or no line to it). */
const offered = (): boolean => activeLocale() !== "en" || hasFeature("i18n_chinese");

/** The script `text` is written in: Chinese by its own, `""` for anything else; undefined where languages are not offered. */
export const contentLang = (text: string): "zh-Hans" | "zh-Hant" | "" | undefined => (offered() ? scriptLangForText(text, activeLocale()) : undefined);

/** The app's own words inside an element that carries a `contentLang`. */
export const ownWordsLang = (): string | undefined => (offered() ? htmlLangFor(activeLocale()) : undefined);
