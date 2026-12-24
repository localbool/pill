// The name a picture inside a Markdown deliverable is noted by (`geometry`'s `label`): pure, so the files layer that
// opens a picture (`showFile`) and the bridge that keeps its notes (`noteSinkBridge.ts`) name it the same way.

import { withoutChipSuffix } from "../files/fileLinks";
import { NAME_MOST } from "./types";

// Kept here too for the callers that name a picture: the words themselves are pure, with the file links (`files/fileLinks.ts`).
export { withoutChipSuffix };

/** Ids and hashes the hub keeps: never a picture's name on a note. */
const RAW_LABEL = /^(pill-att:\/\/|pill-wiki-asset:\/\/|att_[0-9A-HJKMNP-TV-Z]{26}|was_[0-9A-HJKMNP-TV-Z]{26}|sha256:)/i;

/**
 * The name a picture inside a deliverable is noted by (`geometry`'s `label`): what it is called on screen, one line,
 * at most `NAME_MOST` characters; never an id or a hash while it has a name, else its file's name, else "Image".
 */
export function imageNoteLabel(title: string | undefined, name: string): string {
  const clean = (t: string | undefined) => Array.from((t ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim()).slice(0, NAME_MOST).join("").trim();
  const t = withoutChipSuffix(clean(title));
  if (t && t !== "Picture" && !RAW_LABEL.test(t)) return t;
  const file = clean(name.split(/[\\/]/).pop());
  return file && !RAW_LABEL.test(name) && !RAW_LABEL.test(file) ? file : "Image";
}

/**
 * Each picture's name in one document, in the order the document has them, made its own: a name seen before takes
 * the next free number (`Image`, `Image 2`; `Desktop — Dark`, `Desktop — Dark 2`), never one another picture is
 * called, so two pictures never share notes, pins or a picked mark. The same list always gives the same names.
 */
export function uniqueImageLabels(bases: readonly string[]): string[] {
  const taken = new Set(bases);
  const used = new Set<string>();
  return bases.map((b) => {
    if (!used.has(b)) {
      used.add(b);
      return b;
    }
    // Numbered, it is still at most `NAME_MOST` characters: the name gives way to its number (R2-M2).
    const numbered = (k: number) => {
      const tail = ` ${k}`;
      return `${Array.from(b).slice(0, NAME_MOST - tail.length).join("").trim()}${tail}`;
    };
    let n = 2;
    while (used.has(numbered(n)) || taken.has(numbered(n))) n++;
    const label = numbered(n);
    used.add(label);
    return label;
  });
}
