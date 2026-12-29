// What a member sends an agent from here (a steer's opening words, a new thread's brief) is in English whatever language
// the app speaks (wiki architecture/i18n-chinese-localization, decision 4): the agent answers in the member's own words'
// language, never in the app's. A function that says a place, a name or a fact both on the screen and to an agent takes
// the one that says it (`Say`): `t` for the screen, `inEnglish` for the agent.

import { t, tIn } from "../i18n/t";

/** What says a word: the app's own `t`, or `inEnglish`. */
export type Say = typeof t;

export const inEnglish: Say = (key, ...params) => tIn("en", key, ...params);
