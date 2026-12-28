import { t } from "../i18n/t";
import "../i18n/catalogs/en/voice";

/**
 * Short dictations skip cleanup (Settings > Voice > Cleanup): under `short_max_words` words, while `skip_short` is on,
 * the hub keeps the words as spoken without asking the cleanup model. Its bounds and default, as the hub keeps them
 * (`DEFAULT_SHORT_MAX_WORDS`, 1 to 500).
 */
export const SHORT_WORDS_DEFAULT = 40;
export const SHORT_WORDS_LEAST = 1;
export const SHORT_WORDS_MOST = 500;

/** What a row of the record, or the hub's status, says of cleanup's short-dictation setting. */
export interface ShortSkipCleanup {
  skip_short?: unknown;
  short_max_words?: unknown;
}

/**
 * Whether the hub keeps the setting: a hub that does always says `skip_short` in its status (a row written before the
 * setting has none, so the status decides there); an older hub says it nowhere, and its rows are never drawn.
 */
export function shortSupported(row: ShortSkipCleanup | null | undefined, status: ShortSkipCleanup | null | undefined): boolean {
  return typeof row?.skip_short === "boolean" || typeof status?.skip_short === "boolean";
}

/** Whether short dictations skip cleanup: on unless the row says off. */
export function skipsShort(row: ShortSkipCleanup | null | undefined): boolean {
  return row?.skip_short !== false;
}

/** The threshold kept, or the default where none is (a row from before the setting). */
export function shortWords(row: ShortSkipCleanup | null | undefined): number {
  const n = Number(row?.short_max_words);
  return Number.isFinite(n) && n > 0 ? n : SHORT_WORDS_DEFAULT;
}

/** The count's unit, as many as it says: "word" for one, else "words". */
export const wordsUnit = (n: number): string => t(n === 1 ? "voice.dictation.unitOne" : "voice.dictation.unitMany");
