// Which way a name is written, for the lists every screen draws. Pure.

/**
 * A letter of a right-to-left script (Hebrew, Arabic, Syriac, Thaana, N'Ko, Samaritan, Mandaic, Adlam), or RLM or ALM.
 * By `Script_Extensions`, so a letter several of them share (the tatweel, U+0640) counts. No script newer than
 * Unicode 9: an older Safari refuses the whole expression over a name it does not know.
 */
const RTL_FIRST = /[\u200F\u061C\p{Script_Extensions=Hebrew}\p{Script_Extensions=Arabic}\p{Script_Extensions=Syriac}\p{Script_Extensions=Thaana}\p{Script_Extensions=Nko}\p{Script_Extensions=Samaritan}\p{Script_Extensions=Mandaic}\p{Script_Extensions=Adlam}]/u;

/**
 * Which way a name runs, by its first letter or direction mark (LRM, RLM, ALM), whichever comes first (HTML's
 * `dir="auto"`, worked out here): said as the name's own `dir`, so it is cut at its own end. Chrome keeps a `dir="auto"`
 * element's first reading when its words change in place (a Discussion renamed under a drawn chip or in the sidebar), so
 * the direction is never left to it.
 */
export function nameDir(words: string): "ltr" | "rtl" {
  const first = /[\p{L}\u200E\u200F\u061C]/u.exec(words);
  return first && RTL_FIRST.test(first[0]) ? "rtl" : "ltr";
}
