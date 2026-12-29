// The app in another language for a while, as a member's hub has it: for the tests that read words in each
// (src/i18n/store.ts switches; what `t` says, and what stands between words, follow).

import assert from "node:assert/strict";
import { load } from "./appearance-lib.mjs";

const S = await load("i18n/store.ts");
const { flush } = await import(import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js"));

/** What `f` gives with the app speaking `locale`; in English again after. */
export const inLocale = async (locale, f) => {
  const leave = S.connectLocale({ offered: () => true, pref: () => locale, save: async () => {} });
  flush();
  await S.localeSettled();
  flush();
  try {
    assert.equal(S.activeLocale(), locale);
    return f();
  } finally {
    leave();
    S.forgetLocale();
    await S.localeSettled();
    flush();
  }
};
