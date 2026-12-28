// The sealed secret field's pure half (`SealedSecretField.tsx`): how a pasted value is cleaned, how much of it arrived
// (said without the value), and the size a secret holds here. No page: tested on its own.

import "../i18n/catalogs/en/panels";
import { t, tIn } from "../i18n/t";

/** The most bytes a secret's value holds here: the hub's own limit too (`SECRET_VALUE_MOST`, 64 KiB). */
export const MAX_SECRET_BYTES = 64 * 1024;

/** One kind of line break, whatever the clipboard held: `\r\n` and a lone `\r` become `\n`. */
export const normalizeBreaks = (s: unknown): string => String(s ?? "").replace(/\r\n?/g, "\n");

/**
 * What is saved: one kind of line break; a value of one line loses the white space at its ends (a line break after it
 * too); a value of several lines (a key file) is kept whole, its last line break too.
 */
export function cleanSecretValue(raw: unknown): string {
  const t = normalizeBreaks(raw);
  return /\n/.test(t.trim()) ? t : t.trim();
}

/**
 * What is saved of a value kept to the letter (a password, whose own spaces at its ends count): every line break gone,
 * and nothing else.
 */
export const exactSecretValue = (raw: unknown): string => normalizeBreaks(raw).replace(/\n/g, "");

/** The value's size in bytes, as UTF-8. */
export function secretBytes(s: string): number {
  return new TextEncoder().encode(s).length;
}

/** Whether a value is more than a secret holds here. */
export const tooBigSecret = (s: string, max: number = MAX_SECRET_BYTES): boolean => secretBytes(s) > max;

/** How much of a value arrived, never what: its characters, its lines (a last line break is not a line), its bytes. */
export function measureSecret(s: string): { empty: boolean; bytes: number; lines: number; chars: number } {
  if (!s) return { empty: true, bytes: 0, lines: 0, chars: 0 };
  return { empty: false, bytes: secretBytes(s), lines: s.replace(/\n+$/, "").split("\n").length, chars: [...s].length };
}

/** "32 characters", or "7 lines, 425 characters" for several lines; empty for an empty value. */
export function countSecret(s: string): string {
  const m = measureSecret(s);
  if (m.empty) return "";
  const chars = t(m.chars === 1 ? "panels.kit.secret.character" : "panels.kit.secret.characters", { n: m.chars });
  return m.lines > 1 ? `${t("panels.kit.secret.lines", { n: m.lines })}${t("common.kit.comma")}${chars}` : chars;
}

/** A size limit in words: `64 KB`, `1.5 KB`, `512 bytes`. */
export function sizeWords(bytes: number): string {
  if (bytes < 1024) return t("panels.kit.secret.bytes", { n: String(bytes) });
  const kb = bytes / 1024;
  return `${Number.isInteger(kb) ? kb : kb.toFixed(1)} KB`;
}

/** What is said when a paste (or a move) would be more than the field takes, from its own limit. */
export const tooBigLine = (maxBytes: number = MAX_SECRET_BYTES): string => t("panels.kit.secret.tooBig", { size: sizeWords(maxBytes) });
/** The same at the default limit, in English: a constant follows no language. */
export const TOO_BIG_ENGLISH = tIn("en", "panels.kit.secret.tooBig", { size: `${MAX_SECRET_BYTES / 1024} KB` });
