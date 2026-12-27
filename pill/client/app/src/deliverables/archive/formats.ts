// Which files are archives this app opens, what each is called, the most that is read of one, and the ways one can fail
// to open. Pure. A name's own ending always says more than its type: a `.docx`, an `.apk` or a `.jar` is a zip inside and
// is often sent as one, and is never opened as an archive; nor is a lone `.gz` (a dump, a log), which holds one file.

import { mimeOf } from "../adapters/routing";

export type ArchiveFormat = "zip" | "tar" | "tar.gz";

const BY_EXT: Readonly<Record<string, ArchiveFormat>> = { zip: "zip", tar: "tar", tgz: "tar.gz", "tar.gz": "tar.gz" };
const BY_MIME: Readonly<Record<string, ArchiveFormat>> = {
  "application/zip": "zip",
  "application/x-zip-compressed": "zip",
  "application/x-tar": "tar",
  "application/tar": "tar",
  "application/x-compressed-tar": "tar.gz",
  "application/x-tgz": "tar.gz",
};

/** The archive a file is, by its extension (`zip`, `tar.gz`), or by its type where its name has none; null for any other. */
export function archiveFormatOf(mime: string, ext: string): ArchiveFormat | null {
  const e = ext.toLowerCase().replace(/^\./, "");
  const [table, key] = e ? [BY_EXT, e] : [BY_MIME, mimeOf(mime)];
  return Object.hasOwn(table, key) ? table[key]! : null;
}

/** What an archive is called on a card: `ZIP`, `TGZ`, `TAR.GZ`. */
export const archiveLabel = (format: ArchiveFormat, ext: string): string => (ext && Object.hasOwn(BY_EXT, ext) ? ext : format).toUpperCase();

const MiB = 1 << 20;
/** The most entries listed: past it, the first of them, and how many there are. */
export const ENTRIES_MOST = 10_000;
/** The most bytes of a zip's directory read, whatever it says its size is. */
export const DIRECTORY_MOST = 32 * MiB;
/** The most of a zip's directory a card reads, as it is scrolled to by itself. */
export const CARD_DIRECTORY_MOST = MiB;
/** The most bytes one entry opens to in a preview: by its header, and again as it is inflated. */
export const PREVIEW_ENTRY_MOST = 32 * MiB;
/** The most bytes one entry is unpacked to for a download, as it is made in this device's memory: a phone or a tablet has less. */
export const SAVE_ENTRY_MOST = 512 * MiB;
export const SAVE_ENTRY_MOST_TOUCH = 128 * MiB;
/** The most bytes of a tar (or a gzipped one) read, and the most it opens to. */
export const TAR_MOST = 50 * MiB;
export const TAR_UNPACKED_MOST = 100 * MiB;

export type ArchiveTrouble =
  /** Not an archive, cut short, or not the bytes it says. */
  | "corrupt"
  /** Past what is read of a tar: as it is stored, or unpacked. */
  | "too-large"
  | "too-large-unpacked"
  /** A zip's directory past what the caller reads of one (a card). */
  | "directory-too-large"
  /** One entry past the most asked for. */
  | "entry-too-large"
  | "encrypted"
  /** A compression this can't open. */
  | "unsupported"
  /** The read broke off: worth another try. */
  | "dropped";

/** Why an archive, or one entry of it, did not open. `size`: how large it is, where that was learnt. */
export class ArchiveError extends Error {
  readonly why: ArchiveTrouble;
  readonly size: number | null;
  constructor(why: ArchiveTrouble, message: string = why, size: number | null = null) {
    super(message);
    this.name = "ArchiveError";
    this.why = why;
    this.size = size;
  }
}

/** Whether a read ended because it was let go. */
export const letGo = (e: unknown): boolean => (e as { name?: unknown } | null)?.name === "AbortError";

/** Why something failed: its own reason, else that it broke off. A read let go is thrown on. */
export function troubleOf(e: unknown): ArchiveError {
  if (letGo(e)) throw e;
  return e instanceof ArchiveError ? e : new ArchiveError("dropped", e instanceof Error ? e.message : String(e));
}

/** One thing in an archive. Its path is clean (`paths.ts`), never one to write to. */
export interface ArchiveEntry {
  /** Its place in the archive: two entries may share a path. */
  id: number;
  path: string;
  /** A `link` (a symlink, a hard link, a device) is listed and never followed. */
  kind: "file" | "folder" | "link";
  /** Its unpacked size, as the archive says it. */
  size: number;
  encrypted: boolean;
  /** The name of the compression it is in, where that is one this can't open. */
  unsupported: string | null;
}

export interface ExtractOptions {
  /** The most bytes it may open to; past it `entry-too-large`, whatever its header said. */
  most: number;
  signal?: AbortSignal | null;
  onProgress?: (p: { loaded: number; total: number | null }) => void;
}

/** An archive's list, and its entries' bytes. */
export interface OpenedArchive {
  format: ArchiveFormat;
  entries: ArchiveEntry[];
  /** How many entries it has, when that is more than are listed. */
  more: number | null;
  /** One entry's bytes, unpacked, a piece at a time: checked against what its header says as they end. */
  extract: (entry: ArchiveEntry, opts: ExtractOptions) => AsyncGenerator<Uint8Array, void, undefined>;
}

/** Bytes read by range: `[start, end)`. */
export interface RangeBytes {
  size: (signal?: AbortSignal | null) => Promise<number>;
  read: (start: number, end: number, signal?: AbortSignal | null) => Promise<Uint8Array>;
}

export function stopIfAsked(signal?: AbortSignal | null): void {
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
}

/** An entry's pieces as one Blob, joined every few MiB so a large one is never held in the page's heap whole. */
export async function blobOf(pieces: AsyncIterable<Uint8Array>, type = ""): Promise<Blob> {
  const blobs: Blob[] = [];
  let run: Uint8Array[] = [];
  let held = 0;
  const join = () => {
    if (run.length) blobs.push(new Blob(run as BlobPart[]));
    run = [];
    held = 0;
  };
  for await (const p of pieces) {
    run.push(p);
    held += p.byteLength;
    if (held >= 4 * MiB) join();
  }
  join();
  return new Blob(blobs, { type });
}
