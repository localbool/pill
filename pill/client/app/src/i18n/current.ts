// The language the app speaks now, for the plain functions that write a time or a number (`times.ts`, `kit/say.ts`).
// They are read by tests and by modules with no page, where it is English; the app's store says the real one
// (`store.ts`), a signal, so what is drawn with them follows a switch.

import type { SupportedLocale } from "./types";

let read: () => SupportedLocale = () => "en";
export const localeNow = (): SupportedLocale => read();
export const localeReadBy = (from: () => SupportedLocale): void => void (read = from);
