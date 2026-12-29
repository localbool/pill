// What a thing an ask brings is, as it is drawn (B66): a page of the record; a web address, opened in the browser and
// never read here; a picture, a clip, a recording or a PDF to show in place, read from where it is (`askMedia.ts`); any
// other file where its thread runs, or one the hub keeps, as a card that opens it; or words that name nothing here.
// Pure: no page, no hub. Read the same way by the ask's own screen (`Ledger.tsx`) and the card's strip (`AskAttached.tsx`).

import { imageRef } from "../md/imageRef";
import { extOf, kindOf, looksLikePath, nameOf, safeMediaType } from "../files/fileLinks";
import type { Kind } from "../files/fileLinks";
import { t } from "../i18n/t";
import { bracketed } from "../i18n/join";
import "../i18n/catalogs/en/asks";

export type MediaKind = "image" | "video" | "pdf" | "audio";

type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : "");

export type Shown =
  | { as: "page"; page: string }
  | { as: "web"; href: string }
  /**
   * Shown in place. `src`: what `useAskMedia` reads (a path as written, a kept picture, a `pill-att://`). `path`: the
   * file to open full size where its thread runs; null for what the hub keeps, opened from `src`. `type`: the type its
   * asker gave a file whose name has no ending (`safeMediaType`), which it is read and opened as; left out otherwise.
   */
  | { as: "media"; media: MediaKind; src: string; path: string | null; type?: string }
  /** A file where the thread runs, opened from its card (`openThreadFile`); `type` as above. */
  | { as: "file"; path: string; kind: Kind; type?: string }
  /** A file the hub keeps, opened from its card (`openKeptFile`). */
  | { as: "kept"; id: string }
  /** Names nothing here: its words. */
  | { as: "words" };

const HASH = /^sha256:[0-9a-f]{64}$/i;
/** Any `scheme:` (a Windows drive is no scheme): never read in place. */
const SCHEME = /^[a-z][a-z0-9+.-]+:/i;
const WEB = /^https?:\/\//i;

/** Text files a bare name may name by its extension alone; any other kind (a picture, a PDF, a page) by its own. */
const TEXT_NAMED = new Set(
  "md mdx txt json jsonl csv tsv log yaml yml toml ts tsx js jsx mjs cjs vue svelte rs py sh zsh sql diff patch html css scss xml env ini conf cfg lock go rb php java kt swift cs c h cpp hpp".split(" "),
);

/**
 * The path an ask's link or picture names on its thread's machine, or null when it names none. Read as a picture's
 * source is (`md/imageRef.ts`): `file://localhost/` is this machine, and another host (`file://server/`, `//host`) or
 * any other scheme is no file. A name with no folder from a root, home or here is a file only when it reads as one:
 * an extension the app knows (`out/report.md`, `chart.png`), never a version (`v1.2.3`), an address (`pill.dev`,
 * `ops@example.com`) or a bare reference (`ABC-123`). An `@` in a folder's or a file's name is a file
 * (`assets/icon@2x.png`, `node_modules/@scope/pkg/README.md`); one in a name with no folder reads as an address.
 */
export function evidencePath(at: string): string | null {
  const a = at.trim();
  const ref = imageRef(a);
  if (ref?.kind !== "file") return null;
  const path = ref.path;
  if (/^file:/i.test(a) || /^(\/|~\/|\.{1,2}\/|[a-z]:[\\/])/i.test(path)) return path;
  if (!looksLikePath(path) || (path.includes("@") && !path.includes("/")) || /\.\d+$/.test(path)) return null;
  return kindOf(path) !== "text" || TEXT_NAMED.has(extOf(path)) ? path : null;
}

/** A file attachment's path: any path where its thread runs, as `imageRef` reads one; a file says it is one. */
function filePath(at: string): string | null {
  const ref = imageRef(at.trim());
  return ref?.kind === "file" ? ref.path : null;
}

/** What a file is shown as, by its name's ending, else by the type the asker gave (only when its name says none). */
export function mediaOf(path: string, mediaType?: string): MediaKind | null {
  const k = kindOf(path);
  if (k === "picture") return "image";
  if (k === "video" || k === "audio" || k === "pdf") return k;
  if (extOf(path)) return null;
  // An SVG is drawn only when its name says it is one; never a page (`safeMediaType`).
  return safeMediaType(mediaType)?.media ?? null;
}

/**
 * What a file the hub keeps is shown as: by the type the hub found it is (`media_type`, filled from its bytes), an SVG
 * among pictures (read as the file it is, drawn from a `data:` address, `askMedia.ts`); else by its name's ending.
 */
export function keptMediaOf(name: string, mediaType: string): MediaKind | null {
  const type = mediaType.split(";")[0]!.trim().toLowerCase();
  if (type === "image/svg+xml") return "image";
  return safeMediaType(type)?.media ?? mediaOf(name);
}

/** The type a file is read and opened as when its name has no ending and its asker gave one this app shows. */
const typeOf = (path: string, mediaType: string): { type?: string } => {
  const said = extOf(path) ? null : safeMediaType(mediaType);
  return said ? { type: said.mime } : {};
};

/**
 * Whether it is shown with no thread to read it through (a task's or a routine's ask): a page, a web address, or a
 * picture the hub keeps by its hash, read from the hub's own store. Anything else is read where its thread runs.
 */
export function needsNoThread(shown: Shown): boolean {
  return shown.as === "page" || shown.as === "web" || (shown.as === "media" && shown.path === null && HASH.test(shown.src));
}

/** What an attachment is, as it is drawn. */
export function shownAs(item: Row): Shown {
  const kind = s(item.kind);
  const at = s(item.at).trim();
  if (kind === "page") return s(item.page) ? { as: "page", page: s(item.page) } : { as: "words" };
  if (WEB.test(at)) return kind === "picture" ? { as: "words" } : { as: "web", href: at };
  if (kind === "picture") {
    if (HASH.test(at)) return { as: "media", media: "image", src: at, path: null };
    const ref = imageRef(at);
    if (ref?.kind === "att") return { as: "media", media: "image", src: `pill-att://${ref.id}`, path: null };
    const path = evidencePath(at);
    if (!path) return { as: "words" };
    // By a `file://` address: never drawn in place, a card that opens it.
    return SCHEME.test(at) ? { as: "file", path, kind: kindOf(path) } : { as: "media", media: "image", src: at, path };
  }
  if (kind === "file") {
    if (HASH.test(at)) return { as: "media", media: "image", src: at, path: null };
    const ref = imageRef(at);
    if (ref?.kind === "att") {
      // A file the hub keeps (one a thread's ask named by its path, kept with it): a picture, an SVG, a clip or a
      // recording shown in place, read as the type the hub found it is; a PDF or anything else opens from its card.
      const media = keptMediaOf(s(item.title), s(item.media_type));
      const type = s(item.media_type).trim();
      return media && media !== "pdf" ? { as: "media", media, src: `pill-att://${ref.id}`, path: null, ...(type ? { type } : {}) } : { as: "kept", id: ref.id };
    }
    const path = filePath(at);
    if (!path) return { as: "words" };
    const media = mediaOf(path, s(item.media_type));
    const type = typeOf(path, s(item.media_type));
    // A PDF is a card: read only when it is opened. Anything by a `file://` address, too.
    if (media && media !== "pdf" && !SCHEME.test(at)) return { as: "media", media, src: at, path, ...type };
    return media ? { as: "file", path, kind: media === "image" ? "picture" : media, ...type } : { as: "file", path, kind: kindOf(path) };
  }
  if (kind === "link") {
    const path = evidencePath(at);
    if (!path) return { as: "words" };
    const media = mediaOf(path);
    return media && media !== "pdf" && !SCHEME.test(at) ? { as: "media", media, src: at, path } : { as: "file", path, kind: kindOf(path) };
  }
  return { as: "words" };
}

/** What a thing an ask brings is called on screen: its title, else its file's name; never a hash or an id. */
export function attachmentName(item: Row, shown: Shown = shownAs(item)): string {
  const title = s(item.title).trim();
  if (title) return title;
  if (shown.as === "file" || (shown.as === "media" && shown.path)) return nameOf(shown.as === "file" ? shown.path : shown.path!);
  const at = s(item.at);
  const name = at.split("/").pop() ?? "";
  if (shown.as === "media" || shown.as === "kept" || /^(sha256:|pill-att:|att_)/i.test(at) || /^[0-9a-f]{32,}$/i.test(name) || !name) {
    return shown.as === "media" ? FALLBACK[shown.media] : t("asks.kind.file");
  }
  return at;
}

const FALLBACK: Record<MediaKind, string> = { get image() { return t("asks.picture"); }, get video() { return t("asks.clip"); }, get audio() { return t("asks.recording"); }, pdf: "PDF" };

/**
 * What kind of thing it is, in a word, for the line beside it when it has no note of its own; none when the word would
 * only say again what its name does (a file is a file, a text file's name says it is text).
 */
export function kindWord(shown: Shown): string {
  if (shown.as === "media") return FALLBACK[shown.media];
  if (shown.as === "file") return shown.kind === "picture" ? t("asks.picture") : shown.kind === "pdf" ? "PDF" : shown.kind === "video" ? t("asks.clip") : shown.kind === "audio" ? t("asks.recording") : shown.kind === "html" ? t("asks.kind.web") : "";
  return "";
}

/**
 * A key for each thing an ask brings that stays the same while its ask changes around it (a part answered, a note
 * added), so what shows it is kept, not drawn and read again: its kind and what it names, and which of the same it is.
 */
export function attachmentKeys<T extends Row>(items: readonly T[]): Array<{ key: string; item: T; n: number }> {
  const seen = new Map<string, number>();
  return items.map((item, i) => {
    const base = `${s(item.kind)}\u0000${s(item.at) || s(item.page)}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    // `n`: its place among all the ask brings, as its asker gave them, counted from 1 (`attachmentNoteName`).
    return { key: `${base}\u0000${n}`, item, n: i + 1 };
  });
}

/**
 * What notes on one thing an ask brings call it, so the asker knows which one each is on: with more than one, its kind
 * and its place among them all as the asker gave them, counted from 1 (`Picture #39`, the 39th of its attachments), and
 * its own name when it has one (`Picture #39 (Delivery Matrix, Phone Detail)`). Alone, its name as it shows.
 */
export function attachmentNoteName(item: Row, n: number, total: number, shown: Shown = shownAs(item)): string {
  const name = attachmentName(item, shown);
  if (total < 2 || n < 1) return name;
  const word = shown.as === "media" ? FALLBACK[shown.media] : kindWord(shown) || t("asks.kind.file");
  return name === word || name === t("asks.kind.file") ? `${word} #${n}` : bracketed(`${word} #${n}`, name);
}

/** The icon a thing it brings is drawn with, from the app's sprite. */
export function iconOf(shown: Shown, kind: string): string {
  if (shown.as === "page") return "i-doc";
  if (shown.as === "web") return "i-link";
  const media = shown.as === "media" ? shown.media : shown.as === "file" ? ({ picture: "image", pdf: "pdf", video: "video", audio: "audio" } as Record<string, MediaKind>)[shown.kind] : undefined;
  if (media === "image") return "i-img";
  if (media === "video") return "i-play";
  if (media === "audio") return "i-mic";
  if (media === "pdf") return "i-doc";
  return kind === "link" ? "i-link" : "i-clip";
}
