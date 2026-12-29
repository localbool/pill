// What stands between words set side by side, as the member's language writes it. No words here, so what the first
// screen brings along may read it.

import { localeNow } from "../i18n/current";

/** Between names in a list: "Atlas, Northwind". */
export const nameComma = (): string => (localeNow() === "en" ? ", " : "、");
/** Between facts on a line: "Offline, 3 threads". */
export const factComma = (): string => (localeNow() === "en" ? ", " : "，");
/** Between groups that hold commas of their own: "Dia, standard; Brave, read-only". */
export const semicolon = (): string => (localeNow() === "en" ? "; " : "；");
/** Between a label and what it says: "Used today: 12 of 60". */
export const colon = (): string => (localeNow() === "en" ? ": " : "：");
/** One sentence, or a word of state, and the sentence after it: "Not answering. Open it, then test again." */
export const sentences = (first: string, then: string): string => (localeNow() === "en" ? `${first.replace(/\.$/, "")}. ${then}` : `${first.replace(/[.。]$/, "")}。${then}`);
/** A place in an order, inside a sentence: "2nd" in English; the number alone where a language's own words say the rest. */
export const nth = (n: number): string => (localeNow() === "en" ? `${n}${n % 100 > 10 && n % 100 < 14 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}` : String(n));
