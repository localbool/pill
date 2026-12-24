// A spoken answer to an ask, signed as dictated (`dictation/signature.ts`), the same on every path an answer goes by:
// a card's buttons, Send all, an Inbox row, a draft's yes, and Play aloud's listen-after. The signature goes last, after
// the notes made in Review are joined in, so it is never buried mid-text. A comment of any length is signed. Pure.

import { readDictationSignature, withDictationSignature } from "../dictation/signature";

/** An answer in words as its decision line reads it: its first line, the rest, and whether it was spoken (its
 *  signature read off, never a line of it). */
export function wordsDecision(text: string): { line: string; rest: string[]; dictated?: boolean } {
  const spoken = readDictationSignature(text);
  const lines = spoken.text.split("\n").map((l) => l.trim()).filter(Boolean);
  return { line: lines[0] ?? "", rest: lines.slice(1), ...(spoken.dictated ? { dictated: true } : {}) };
}

export function signAnswer(
  dictated: boolean | undefined,
  value: Record<string, unknown>,
  note: string | undefined,
): { value: Record<string, unknown>; note: string | undefined } {
  if (!dictated) return { value, note };
  if (value.kind === "text") {
    const text = String(value.text ?? "");
    return { value: text.trim() ? { ...value, text: withDictationSignature(text) } : value, note };
  }
  if (!note?.trim()) return { value, note };
  return { value, note: withDictationSignature(note) };
}
