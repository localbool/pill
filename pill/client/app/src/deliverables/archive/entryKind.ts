// What an archive's entry is, and what is shown of it: a viewer the app has already, or a card that says why not. Told
// from its name and what the archive's list says, before a byte of it is read.

import { SVG_EXT, kindFor } from "../adapters/routing";
import { CARD_MOST } from "../adapters/safety";
import { mimeOfName } from "../fileTypes";
import { iconFor, glyphFor, kindOf, previewable } from "../library";
import { extensionOf } from "../office/officeFormats";
import { PREVIEW_ENTRY_MOST, SAVE_ENTRY_MOST, archiveFormatOf } from "./formats";
import type { ArchiveEntry, ArchiveTrouble } from "./formats";
import { nameOf } from "./paths";
import type { ArchiveTree, TreeNode } from "./tree";
import "../../i18n/catalogs/en/deliverables";
import { t } from "../../i18n/t";

/** Files of words that go by a name with no ending, or start with a dot. */
const TEXT_NAME =
  /^(?:readme|licen[cs]e|copying|notice|authors|contributors|changelog|changes|news|todo|install|version|codeowners|makefile|dockerfile|containerfile|procfile|gemfile|rakefile|brewfile|justfile|jenkinsfile|vagrantfile|\.(?:gitignore|gitattributes|gitmodules|dockerignore|npmignore|npmrc|nvmrc|editorconfig|prettierrc|prettierignore|eslintrc|eslintignore|babelrc|env|bashrc|zshrc|profile))$/i;
/** Archives this app opens, and those it does not. */
const ARCHIVE_EXT = new Set(["7z", "rar"]);

/** An entry's type, by its name. */
export function entryMime(path: string): string {
  const name = nameOf(path);
  return TEXT_NAME.test(name) ? "text/plain" : mimeOfName(name);
}

/** What an entry is called in a card's tokens: `PDF`, `BIN`; `File` where its name says nothing. */
export function entryLabel(path: string): string {
  const ext = extensionOf(nameOf(path));
  return ext && ext.length <= 10 ? ext.toUpperCase() : t("deliverables.file");
}

export const isNested = (path: string): boolean => {
  const ext = extensionOf(nameOf(path));
  return archiveFormatOf("", ext) !== null || ARCHIVE_EXT.has(ext);
};

/** The glyph a file's row leads with. */
export function entryGlyph(path: string): string {
  if (isNested(path)) return iconFor("file");
  return glyphFor(nameOf(path), entryMime(path));
}

export type EntryPlan = "read" | "encrypted" | "unsupported" | "nested" | "empty" | "none" | "big";

/** What is shown of an entry: read and drawn (`read`), or the card that says why it is not. */
export function planOf(e: ArchiveEntry): EntryPlan {
  if (e.encrypted) return "encrypted";
  if (e.unsupported) return "unsupported";
  if (isNested(e.path)) return "nested";
  if (e.size === 0) return "empty";
  if (!previewable(nameOf(e.path), entryMime(e.path))) return "none";
  return e.size > PREVIEW_ENTRY_MOST ? "big" : "read";
}

/** Whether an entry's own bytes can be had for a download, on a device that makes one of `most` bytes. */
export const savable = (e: ArchiveEntry, failed: ArchiveTrouble | null = null, most = SAVE_ENTRY_MOST): boolean =>
  e.kind === "file" && !e.encrypted && !e.unsupported && e.size <= most && failed !== "corrupt" && failed !== "encrypted" && failed !== "unsupported";

export const isSvg = (path: string): boolean => SVG_EXT.has(extensionOf(nameOf(path)));

/**
 * Whether an entry may open by itself: a document, a page, a picture, data or code, light, and no dotfile. Never one
 * squeezed again inside (`.svgz`): what the archive says of its size is not what it opens to.
 */
function opensByItself(node: TreeNode): boolean {
  if (extensionOf(nameOf(node.path)) === "svgz") return false;
  const e = node.entry;
  if (!e || e.kind !== "file" || node.noise || nameOf(node.path).startsWith(".") || planOf(e) !== "read" || e.size > CARD_MOST) return false;
  const mime = entryMime(e.path);
  const drawn = kindFor(mime, extensionOf(nameOf(e.path)));
  return drawn !== "audio" && drawn !== "video" && drawn !== "model3d" && (drawn !== null || kindOf(nameOf(e.path), mime) !== "file");
}

/**
 * The file shown first beside the list: a README at the root, else its `index.html`, else the first, shallowest first.
 * The root is the archive's own, or the one folder it is all in. `drawings`: SVGs too.
 */
export function firstShown(tree: ArchiveTree, drawings = true): TreeNode | null {
  const can = new Set(tree.files.filter((n) => opensByItself(n) && (drawings || !isSvg(n.path))));
  const top = tree.top.length === 1 && tree.top[0]!.folder ? tree.top[0]!.children : tree.top;
  const atRoot = top.filter((n) => can.has(n));
  const named = (re: RegExp) => atRoot.find((n) => re.test(nameOf(n.path)));
  const depth = (n: TreeNode) => n.path.split("/").length;
  let first: TreeNode | null = null;
  for (const n of can) if (!first || depth(n) < depth(first)) first = n;
  return named(/^readme(?:\.[a-z]+)?$/i) ?? named(/^index\.html?$/i) ?? first;
}
