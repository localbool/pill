// A wiki page's Markdown, as it is written: text put in where the caret is, the blocks the editor's toolbar writes (a
// callout, a palette, a gallery, a link to a page), a picture's Markdown once the wiki keeps it, which files may be
// sent as one, and what the hub answered an upload, read. Pure: `WikiEditor.tsx` uses it, on a page; the tests, without.

import { WIKI_ASSET_SCHEME, WIKI_RASTER_MOST, WIKI_SVG_MOST, wikiAssetOf } from "../md/imageRef";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/wiki";

/** The text with `insert` put in place of `start`..`end`, and where the caret lands: just after it, or on `select`. */
export function insertAt(value: string, start: number, end: number, insert: string, select?: { from: number; to: number }): { value: string; from: number; to: number } {
  const a = Math.max(0, Math.min(start, end, value.length));
  const b = Math.max(a, Math.min(Math.max(start, end), value.length));
  const next = value.slice(0, a) + insert + value.slice(b);
  if (select) return { value: next, from: a + select.from, to: a + select.to };
  return { value: next, from: a + insert.length, to: a + insert.length };
}

/**
 * A block put in on lines of its own: a blank line before it unless it starts the text or one is there, and one after
 * unless the text goes on with one. What is put in, and where it starts inside that.
 */
export function asBlock(value: string, at: number, block: string): { text: string; lead: number } {
  const before = value.slice(0, at);
  const after = value.slice(at);
  const lead = !before || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const tail = !after ? "\n" : after.startsWith("\n\n") ? "" : after.startsWith("\n") ? "\n" : "\n\n";
  return { text: lead + block + tail, lead: lead.length };
}

/** What the toolbar writes, each with the part chosen once it is in (the words to type over). */
export interface Snippet {
  text: string;
  /** The span chosen once it is in, from the snippet's start. */
  select: { from: number; to: number };
  /** Put in on lines of its own. */
  block: boolean;
}

const chosen = (text: string, words: string, block: boolean): Snippet => {
  const from = text.indexOf(words);
  return { text, select: { from, to: from + words.length }, block };
};

/** A link to another page, its slug chosen to type over: `[[doc]]`. A slug given goes in as it is. */
export function linkSnippet(slug = ""): Snippet {
  return slug ? { text: `[[${slug}]]`, select: { from: slug.length + 4, to: slug.length + 4 }, block: false } : chosen("[[doc]]", "doc", false);
}

/** A callout, GitHub's way: its words chosen to type over. */
export const CALLOUT = (): Snippet => chosen(`> [!NOTE]\n> ${t("wiki.snip.callout")}`, t("wiki.snip.callout"), true);

/** A palette of two swatches, a line each: a name, a colour, an optional token and what it is for. */
export const PALETTE = (): Snippet =>
  chosen(["```palette", `${t("wiki.snip.ink")} #121311 --ink | ${t("wiki.snip.inkFor")}`, `${t("wiki.snip.paper")} #F4F4F1 --paper | ${t("wiki.snip.paperFor")}`, "```"].join("\n"), t("wiki.snip.ink"), true);

/**
 * A gallery in two columns of the wiki's own pictures (at least one): a line a picture, with a caption to type over
 * and Do. A gallery shows only the wiki's pictures, so there is never a placeholder for one in it.
 */
export function gallerySnippet(assets: readonly string[]): Snippet {
  const lines = assets.slice(0, GALLERY_PICK).map((a, i) => `${WIKI_ASSET_SCHEME}${a} | ${t("wiki.snip.caption", { n: i + 1 })} | do`);
  return chosen(["```gallery", "columns: 2", ...lines, "```"].join("\n"), t("wiki.snip.caption", { n: 1 }), true);
}

/** The most pictures a gallery the toolbar writes starts with. */
export const GALLERY_PICK = 6;

/** The wiki's pictures a page's words show already, each once, in the order they first appear. */
export function assetsIn(body: string): string[] {
  const out: string[] = [];
  for (const m of body.matchAll(/pill-wiki-asset:\/\/(was_[0-7][0-9A-HJKMNP-TV-Z]{25})/gi)) {
    const id = wikiAssetOf(m[1]!);
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/** Words a picture's alt text may not hold as they are: what would end it or start a link. */
const ALT_MARKS = /[\[\]\\]/g;

/** Whether a drag carries files (not words or a link). */
export const hasFiles = (dt: DataTransfer | null): boolean => !!dt && [...dt.types].includes("Files");

/** A picture's words from its file's name: `release-flow_v2.png` reads `release flow v2`. Never empty. */
export function altFrom(filename: string): string {
  const base = filename.replace(/^.*[\\/]/, "").replace(/\.[a-z0-9]{1,5}$/i, "");
  const words = base.replace(/[-_.]+/g, " ").replace(/\s+/g, " ").trim();
  // By code point, so a cut never leaves half an emoji: a lone surrogate the hub could not read in the frame.
  return [...(words || t("wiki.snip.picture"))].slice(0, 120).join("");
}

/** A wiki picture's Markdown: `![alt](pill-wiki-asset://was_…)`, the alt text's brackets escaped. */
export function imageMarkdown(alt: string, asset: string): string {
  return `![${alt.replace(ALT_MARKS, (c) => `\\${c}`)}](${WIKI_ASSET_SCHEME}${asset})`;
}

/** The pictures a wiki keeps, by the type a file says it is: anything else is never sent. */
export const IMAGE_TYPES: Readonly<Record<string, "svg" | "raster">> = {
  "image/png": "raster",
  "image/jpeg": "raster",
  "image/webp": "raster",
  "image/gif": "raster",
  "image/avif": "raster",
  "image/svg+xml": "svg",
};
/** The same, by a file's name, for a file that says no type (a drop from some apps). */
const IMAGE_EXT: Readonly<Record<string, "svg" | "raster">> = { png: "raster", jpg: "raster", jpeg: "raster", webp: "raster", gif: "raster", avif: "raster", svg: "svg" };
/** What the file picker offers. */
export const IMAGE_ACCEPT = "image/png,image/jpeg,image/webp,image/gif,image/avif,image/svg+xml,.png,.jpg,.jpeg,.webp,.gif,.avif,.svg";
/** What is said of a file that isn't a picture the wiki keeps. */
export const NOT_A_PICTURE = (): string => t("wiki.pic.only");

/** The files of a paste or a drop that are pictures the wiki keeps (by their type, or by their name when they say none). */
export function imageFiles<F extends { name: string; type: string }>(files: readonly F[]): F[] {
  return files.filter((f) => {
    const ext = /\.([a-z0-9]+)$/i.exec(f.name)?.[1]?.toLowerCase() ?? "";
    return !!(IMAGE_TYPES[f.type.toLowerCase()] ?? (f.type ? undefined : IMAGE_EXT[ext]));
  });
}

const sizeWords = (n: number) => `${Math.round(n / (1 << 20))} MB`;

/** Whether a file is a picture the wiki keeps; and if it isn't, why, in words. */
export function imageProblem(file: { name: string; type: string; size: number }): string {
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? "";
  const kind = IMAGE_TYPES[file.type.toLowerCase()] ?? (file.type ? undefined : IMAGE_EXT[ext]);
  if (!kind) return NOT_A_PICTURE();
  // The hub keeps an SVG only from a file named `.svg`.
  if (kind === "svg" && ext !== "svg") return t("wiki.pic.svgName");
  if (file.size === 0) return t("wiki.pic.empty");
  const most = kind === "svg" ? WIKI_SVG_MOST : WIKI_RASTER_MOST;
  if (file.size > most) return t(kind === "svg" ? "wiki.pic.bigSvg" : "wiki.pic.big", { size: sizeWords(most) });
  return "";
}

/** A pasted picture's name, when the clipboard gives none of its own (`image.png` from a screenshot). */
export function pastedName(file: { name: string; type: string }, n = 1): string {
  if (file.name && file.name !== "image.png" && /\.[a-z0-9]+$/i.test(file.name)) return file.name;
  const ext = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif", "image/svg+xml": "svg" }[file.type.toLowerCase()] ?? "png";
  return `pasted-${n}.${ext}`;
}

/** Most bytes (UTF-8) a wiki picture's file name may be: the hub's `WIKI_ASSET_FILENAME_MOST`. */
export const FILENAME_MOST = 255;
// What shows nothing or turns text around, as the hub's `invisible` says it: controls, the soft hyphen, the Arabic
// letter and Mongolian vowel marks, zero-width and bidirectional marks, joiners and invisible operators, the byte order
// mark, interlinear annotation marks, tags, the fillers that draw as blank (Hangul, Khmer, the grapheme joiner,
// shorthand and musical controls), and the code points Unicode keeps for more of these. Taken out of a file's name;
// format marks that show (Arabic number signs) stay.
const INVISIBLE = /[\p{Cc}\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\uFFF0-\uFFFB\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0000}-\u{E00FF}\u{E01F0}-\u{E0FFF}]/gu;

/**
 * A picture's file name as the hub keeps it, made so before it is sent: one name (a folder mark reads `-`), nothing
 * invisible in it, at most `FILENAME_MOST` UTF-8 bytes, never cut inside a character and keeping its extension. A name
 * left with nothing before its extension reads `pasted-image.<ext>` (the extension from the name, else the type).
 */
export function cleanFilename(name: string, type = ""): string {
  const one = name.replace(INVISIBLE, "").replace(/[\\/]/g, "-").trim();
  // `[^]`, not `.`: a name holding a line or paragraph separator (U+2028, U+2029) keeps its extension too.
  const m = /^([^]*?)(\.[a-z0-9]{1,16})$/i.exec(one);
  let ext = m ? m[2]! : "";
  let stem = m ? m[1]! : one;
  if (!stem.replace(/[.\s]+/g, "")) {
    stem = "pasted-image";
    ext ||= `.${pastedName({ name: "", type }).split(".").pop()}`;
  }
  const enc = new TextEncoder();
  let room = FILENAME_MOST - enc.encode(ext).length;
  let kept = "";
  for (const c of stem) {
    room -= enc.encode(c).length;
    if (room < 0) break;
    kept += c;
  }
  // Cut short, a name never ends in a space before its extension.
  return `${kept.length < stem.length ? kept.trimEnd() || "pasted-image" : kept}${ext}`;
}

/** The asset an upload's answer names, read: `was_…`, or null when it names none. */
export function uploadedAsset(output: unknown): string | null {
  const o = (output ?? {}) as Record<string, unknown>;
  for (const v of [o.id, o.uri]) if (typeof v === "string" && wikiAssetOf(v)) return wikiAssetOf(v);
  return null;
}

/**
 * An upload's refusal said plainly: what the hub said about room, the file's name, size or type, in everyday words;
 * anything else, `fallback`. Room and the name come first: their refusals say "at most" too.
 */
export function uploadRefusal(reason: unknown, fallback = t("wiki.pic.notUploaded")): string {
  const r = typeof reason === "string" ? reason.toLowerCase() : "";
  if (/\bkeeps at most \d+ pictures|no room|too many|\b2,?000\b/.test(r)) return t("wiki.pic.noRoom");
  if (/file name is at most|name is too long/.test(r)) return t("wiki.pic.longName");
  if (/invisible|control character|no folders in it/.test(r)) return t("wiki.pic.badName");
  if (/8 mib|2 mib|too (big|large)|at most/.test(r)) return t("wiki.pic.bigBoth");
  if (/svg/.test(r) && /named/.test(r)) return t("wiki.pic.svgName");
  if (/not a picture|png|jpeg|webp|picture itself|what it is/.test(r)) return t("wiki.pic.cantKeep");
  return fallback;
}
