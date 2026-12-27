// An archive's names made safe to show and to save by. Nothing here writes a file: a path is only ever a place in the
// list, and its last part a download's name. Still, a name comes from anyone: no `..`, no root, no drive, no control
// character, and none of the marks that turn a line's direction round (`exe.gpj` read as `jpg.exe`).

// C0 and C1 controls, line and paragraph separators, the bidirectional marks, embeddings, overrides and isolates, and what
// takes no width at all (two names that look the same are then the same).
// eslint-disable-next-line no-control-regex
const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;

/** The most folders deep a path is drawn: what lies deeper stands in one folder named for the rest of the way. */
export const DEPTH_MOST = 32;
/** The most characters of one name kept. */
const NAME_MOST = 1024;

/** A path as the list has it, or null when nothing of it is left (`../..`, `/`, a control character). */
export function cleanPath(raw: string): string | null {
  const parts = raw
    .replace(UNSEEN, "")
    .replace(/\\/g, "/")
    .replace(/^(?:[/\s]*[A-Za-z]:)+/, "")
    .split("/")
    .filter((p) => !["", ".", ".."].includes(p.trim()))
    .map((p) => (p.length > NAME_MOST ? p.slice(0, NAME_MOST) : p));
  return parts.length ? parts.join("/") : null;
}

/** A clean path's parts, no deeper than `DEPTH_MOST`. */
export function partsOf(path: string): string[] {
  const parts = path.split("/");
  if (parts.length <= DEPTH_MOST) return parts;
  return [...parts.slice(0, DEPTH_MOST - 2), parts.slice(DEPTH_MOST - 2, -1).join("/"), parts.at(-1)!];
}

export const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
export const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** Names Windows keeps for its devices, whatever ending they are given. */
const RESERVED = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i;

/** The name an entry is saved by: its own, with no dot or space at its end, and never one a system keeps for itself. */
export function saveNameOf(path: string): string {
  const name = nameOf(path).replace(/[.\s]+$/, "").trimStart();
  return !name ? "file" : RESERVED.test(name) ? `_${name}` : name;
}

/**
 * What macOS leaves in an archive beside the files: its resource forks' folder, a folder view's own file, and in a tar the
 * twin of each file that holds what only macOS keeps of it (`._name`).
 */
export const isMacNoise = (path: string): boolean => /(?:^|\/)__MACOSX(?:\/|$)/.test(path) || /(?:^|\/)(?:\.DS_Store|\._[^/]+)$/.test(path);

const CP437 =
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0";

/** Bytes as UTF-8, or null where they are not. */
export function utf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Bytes in the old PC character set a zip's names are in unless it says otherwise. */
export function cp437(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b < 0x80 ? String.fromCharCode(b) : CP437[b - 0x80]!;
  return out;
}

/**
 * A zip name's words. Said to be UTF-8, it is read so. Not said, it is the old set, unless its bytes are UTF-8 all the
 * same (macOS and many tools write it and never say so), which text in the old set all but never is by chance.
 */
export const zipName = (bytes: Uint8Array, saidUtf8: boolean): string => utf8(bytes) ?? (saidUtf8 ? new TextDecoder().decode(bytes) : cp437(bytes));
