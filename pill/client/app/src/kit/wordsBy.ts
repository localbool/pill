// A table of words that follows the language: each name reads as a string, said as it is read (`WORDS.allowed`), so a
// screen that draws it is drawn again on a switch and a table's readers need nothing of the catalogs. Kept outside of
// what is drawn, a string read from it does not follow.

import { t } from "../i18n/t";
import type { Key, ParamsOf } from "../i18n/types";

/** A key whose words take nothing to fill them. */
export type PlainKey = { [K in Key]: [] extends ParamsOf<K> ? K : never }[Key];

/** `keys` as the words they say. */
export function wordsBy<K extends string>(keys: Readonly<Record<K, PlainKey>>): { readonly [P in K]: string } {
  const out = {} as Record<K, string>;
  for (const name of Object.keys(keys) as K[]) Object.defineProperty(out, name, { enumerable: true, get: () => (t as (key: PlainKey) => string)(keys[name]) });
  return out;
}
