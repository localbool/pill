// A program's copy (OSC 52), written to this device's clipboard. Writing alone: the sequence's other half asks for the
// clipboard, and a file shown with `cat` or a host reached by ssh could take a copied password with it, so it is never
// answered, not even with nothing. There is no add-on here that can.
//
// Pure: the parser and the writer are passed in.

/** The most a program may copy, in base64. */
const MOST = 1_400_000;

/** The words an OSC 52 copies (`Pc ; Pd`), or null: a question, a clear, another selection than the clipboard, not base64. */
export function copiedBy(data: string): string | null {
  const cut = data.indexOf(";");
  if (cut < 0) return null;
  const which = data.slice(0, cut);
  const words = data.slice(cut + 1).trim();
  if ((which !== "" && !which.includes("c")) || !words || words === "?" || words.length > MOST) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(words), (c) => c.charCodeAt(0))) || null;
  } catch {
    return null;
  }
}

/**
 * Takes every OSC 52: a copy goes to `write` while `may()` (live output of a terminal this member can type into: a copy
 * drawn again would put old words over what they copied since), and nothing is ever sent back. Returns the undo.
 */
export function takeCopies(parser: { registerOscHandler(ident: number, callback: (data: string) => boolean): { dispose(): void } }, may: () => boolean, write: (words: string) => void): () => void {
  const held = parser.registerOscHandler(52, (data) => {
    const words = may() ? copiedBy(data) : null;
    if (words !== null) write(words);
    return true;
  });
  return () => held.dispose();
}
