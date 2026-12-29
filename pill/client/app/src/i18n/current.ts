// The language the app speaks now, for the plain functions that write a time or a number (`times.ts`, `kit/say.ts`).
// They are read by tests and by modules with no page, where it is English; the app's store says the real one
// (`store.ts`), a signal, so what is drawn with them follows a switch.

import type { SupportedLocale } from "./types";

let read: () => SupportedLocale = () => "en";
/** Whether what is said now is for an agent (`inEnglish`). */
let english = false;
export const localeNow = (): SupportedLocale => (english ? "en" : read());
/** The language the app's words are said in now: the one it speaks (`spoken`), or English inside `inEnglish`. */
export const saidIn = (spoken: () => SupportedLocale): SupportedLocale => (english ? "en" : spoken());
/**
 * What `say` gives, every word of it in English whatever the app speaks: words written for an agent, which answers in the
 * language it is written to (a Fix's brief). For words put together at once, never for what is drawn or awaited.
 */
export function inEnglish<T>(say: () => T): T {
  const was = english;
  english = true;
  try {
    return say();
  } finally {
    english = was;
  }
}
export const localeReadBy = (from: () => SupportedLocale): void => void (read = from);
