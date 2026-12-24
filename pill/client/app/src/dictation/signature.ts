// A dictated message, signed: the agent reads that the words were spoken and written down by a speech model, so it
// reads past an obvious mishearing (a homophone, a dropped word) and asks when something is unclear. The signature is
// one paragraph of its own at the very end of the member's words: after the citations above them, before anything the
// composer appends after them (the comments and references block, a brief, an ask's context). As the last paragraph it
// never reaches a thread's title, which the hub takes from the first line. The screens read it off again and draw a
// quiet mark on the message instead (`DictatedBadge`). Pure, so the tests read it as it is.

/** The words the agent reads at the end of a dictated message. */
export const DICTATION_SIGNATURE =
  "[Sent with dictation — transcribed from speech; infer obvious speech-to-text typos or homophones from context and clarify anything ambiguous.]";

/** A message's words with the dictation signature read off: its words as written, and whether it carried one. */
export interface Dictated {
  text: string;
  dictated: boolean;
}

/**
 * The signature read off the end of `text`. Only as its last paragraph (after any trailing blank lines), on a line of
 * its own at the very start or after a line break: words that merely mention dictation, or the signature quoted
 * mid-message, stay the member's.
 */
export function readDictationSignature(text: string): Dictated {
  const end = text.trimEnd();
  if (!end.endsWith(DICTATION_SIGNATURE)) return { text, dictated: false };
  const before = end.slice(0, end.length - DICTATION_SIGNATURE.length);
  if (before && !before.endsWith("\n")) return { text, dictated: false };
  return { text: before.trimEnd(), dictated: true };
}

/** Whether `text` ends with the dictation signature. */
export function hasDictationSignature(text: string): boolean {
  return readDictationSignature(text).dictated;
}

/** `text` signed as dictated, after a blank line; blank words, or words signed already, as they are. */
export function withDictationSignature(text: string): string {
  if (!text.trim() || hasDictationSignature(text)) return text;
  return `${text.trimEnd()}\n\n${DICTATION_SIGNATURE}`;
}

/** `text` signed when `dictated`, else as it is. */
export function signedIf(text: string, dictated: boolean | undefined): string {
  return dictated ? withDictationSignature(text) : text;
}

/** The words with the signature read off, whether or not it was there. */
export function withoutDictationSignature(text: string): string {
  return readDictationSignature(text).text;
}
