// The secret form's words, in the language of the page it is drawn on: secrets.pill.link's own (`standalone.tsx`) or the
// app's (an ask's part, Settings, `/secret`). Never `i18n/t`: it brings the app's store, and this bundle holds none of the
// app (`test/secret-bundle.test.mjs`).

import { secretForm } from "../i18n/catalogs/en/secretForm";
import { spokenWords } from "../i18n/standalone";

export type Word = Extract<keyof typeof secretForm, string>;

/** One of the form's words: `say("band.sentTo", { name })`. */
export const say = spokenWords("secretForm", secretForm);

/**
 * What `@pill/sync` says of a value or a link (`vault.ts`, `secretIntake.ts`), by its English: that package is the wire's,
 * and has no language.
 */
const OF_SYNC: Readonly<Record<string, Word>> = {
  Required: "problem.required",
  "Too short": "problem.tooShort",
  "Too long": "problem.tooLong",
  "Check the number": "problem.number",
  "Use MM/YY": "problem.expiry",
  Expired: "problem.expired",
  "Digits only": "problem.digitsOnly",
  "3 digits": "problem.digits3",
  "4 digits": "problem.digits4",
  "3 or 4 digits": "problem.digits3or4",
  "Check the address": "problem.address",
  "Check the otpauth link": "problem.otpauth",
  "Use a Base32 key": "problem.base32",
  "No fields": "problem.noFields",
  "Link incomplete": "fault.incomplete",
  "Link malformed": "fault.malformed",
  "Not https": "fault.notHttps",
  "Hub id malformed": "fault.hubId",
  "Hub key malformed": "fault.hubKey",
  "Relay malformed": "fault.relay",
  "Relay not https": "fault.relayNotHttps",
  "Key is for another hub": "fault.keyOfOther",
};
/** Those words as the page says them; any other (a caller's own, said already) as they are. */
export const saySync = (words: string): string => (Object.hasOwn(OF_SYNC, words) ? say(OF_SYNC[words]!) : words);
