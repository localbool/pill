// A tar, or a gzipped one, read whole as it comes: it has no directory, so its list is made by walking it. Bounded twice
// (what is read, and what it opens to), as a small gzip can open to any size. What it opens to is kept, joined into one
// Blob, so an entry opened after is a slice of it and nothing is read again.
//
// USTAR (its name and prefix), PAX (`x` for the next entry, `g` for all after it) and GNU's long names (`L`, `K`).

import { ENTRIES_MOST, TAR_MOST, TAR_UNPACKED_MOST, ArchiveError, stopIfAsked, troubleOf } from "./formats";
import type { ArchiveEntry, ArchiveFormat, ExtractOptions, OpenedArchive } from "./formats";
import { cleanPath, utf8 } from "./paths";
import { inflated } from "./zipReader";

const BLOCK = 512;
/** The most a PAX record or a long name holds here: a name, never a file. */
const WORDS_MOST = 1 << 20;
/** How much of what it opens to is joined into a Blob at a time. */
const JOIN = 8 << 20;

const corrupt = (what: string) => new ArchiveError("corrupt", what);

interface TarEntry extends ArchiveEntry {
  /** Where its bytes start in the opened tar. */
  at: number;
}

const latin1 = (b: Uint8Array): string => Array.from(b, (c) => String.fromCharCode(c)).join("");
/** A field's words, up to its first NUL. */
function words(b: Uint8Array): string {
  const nul = b.indexOf(0);
  const own = nul < 0 ? b : b.subarray(0, nul);
  return utf8(own) ?? latin1(own);
}

/** A number: octal digits, or (its first bit set) base 256, as GNU writes one too large for them. */
function numberIn(b: Uint8Array): number {
  if (b[0]! & 0x80) {
    // A negative one (0xff first) is no size.
    if (b[0]! & 0x40) throw corrupt("a size below nothing");
    let n = b[0]! & 0x3f;
    for (let i = 1; i < b.byteLength; i++) n = n * 256 + b[i]!;
    if (!Number.isSafeInteger(n)) throw corrupt("a size past what can be");
    return n;
  }
  const t = latin1(b).replace(/\0.*$/s, "").trim();
  if (t === "") return 0;
  if (!/^[0-7]+$/.test(t)) throw corrupt("a size that is no number");
  const n = parseInt(t, 8);
  if (!Number.isSafeInteger(n)) throw corrupt("a size past what can be");
  return n;
}

/** Whether a header's bytes add up to what it says they do (counted unsigned, or signed as some old ones were). */
function addsUp(h: Uint8Array): boolean {
  let said: number;
  try {
    said = numberIn(h.subarray(148, 156));
  } catch {
    return false;
  }
  let unsigned = 0;
  let signed = 0;
  for (let i = 0; i < BLOCK; i++) {
    const c = i >= 148 && i < 156 ? 32 : h[i]!;
    unsigned += c;
    signed += c > 127 ? c - 256 : c;
  }
  return said === unsigned || said === signed;
}

/** PAX records, `<length> <key>=<value>\n` each; those that don't read so end it. */
export function paxOf(b: Uint8Array): Map<string, string> {
  const out = new Map<string, string>();
  for (let at = 0; at < b.byteLength; ) {
    const space = b.indexOf(32, at);
    if (space < 0 || space - at > 10) break;
    const digits = latin1(b.subarray(at, space));
    const to = at + Number(digits);
    if (!/^\d+$/.test(digits) || to <= space + 1 || to > b.byteLength) break;
    const eq = b.indexOf(61, space);
    if (eq > space && eq < to) out.set(latin1(b.subarray(space + 1, eq)), utf8(b.subarray(eq + 1, to - 1)) ?? latin1(b.subarray(eq + 1, to - 1)));
    at = to;
  }
  return out;
}

/** Walks a tar given to it a piece at a time (`push`), in pieces of any size. */
export class TarWalk {
  readonly entries: TarEntry[] = [];
  /** Every entry it had, listed or not. */
  seen = 0;
  /** Its end mark was read: whatever follows is not of the tar. */
  ended = false;
  private at = 0;
  private readonly head = new Uint8Array(BLOCK);
  private filled = 0;
  /** Bytes of the entry walked over now still to pass, its padding with them. */
  private pass = 0;
  /** A name or a PAX record being read. */
  private meta: { type: string; bytes: Uint8Array; got: number } | null = null;
  private long: string | null = null;
  private next = new Map<string, string>();
  private always = new Map<string, string>();
  /** How much `always` holds: said again and again, it would grow for as long as the tar runs. */
  private alwaysHeld = 0;
  /** A GNU sparse file's map goes on in the block after. */
  private sparseMore = false;
  private sparseBytes = 0;
  private blank = false;

  push(b: Uint8Array): void {
    let i = 0;
    while (i < b.byteLength && !this.ended) {
      if (this.pass > 0) {
        const n = Math.min(this.pass, b.byteLength - i);
        const m = this.meta;
        if (m && m.got < m.bytes.byteLength) {
          const take = Math.min(n, m.bytes.byteLength - m.got);
          m.bytes.set(b.subarray(i, i + take), m.got);
          m.got += take;
        }
        this.pass -= n;
        this.at += n;
        i += n;
        if (this.pass === 0) this.passed();
        continue;
      }
      const n = Math.min(BLOCK - this.filled, b.byteLength - i);
      this.head.set(b.subarray(i, i + n), this.filled);
      this.filled += n;
      this.at += n;
      i += n;
      if (this.filled === BLOCK) {
        this.filled = 0;
        this.block();
      }
    }
  }

  /** Its bytes are over: a tar with no end mark is whole where it ends between two entries. */
  end(): void {
    if (this.ended) return;
    if (this.filled > 0 || this.pass > 0 || this.sparseMore || this.at === 0) throw corrupt("the tar is cut short");
  }

  private block(): void {
    const h = this.head;
    if (this.sparseMore) {
      this.sparseMore = h[504] !== 0;
      const last = this.entries.at(-1);
      if (last && last.id === this.seen - 1) last.at = this.at;
      if (!this.sparseMore) this.pass = this.sparseBytes;
      return;
    }
    if (h.every((c) => c === 0)) {
      // Two in a row end it; one alone is passed over, as tar itself does.
      if (this.blank) this.ended = true;
      this.blank = true;
      return;
    }
    this.blank = false;
    if (!addsUp(h)) throw corrupt("no tar header");
    const type = h[156] === 0 ? "0" : String.fromCharCode(h[156]!);
    let size = numberIn(h.subarray(124, 136));
    const padded = (n: number) => Math.ceil(n / BLOCK) * BLOCK;
    if (type === "x" || type === "g" || type === "X" || type === "L" || type === "K") {
      if (size > WORDS_MOST) throw corrupt("a name past what can be");
      this.meta = { type, bytes: new Uint8Array(size), got: 0 };
      this.pass = padded(size);
      if (this.pass === 0) this.passed();
      return;
    }
    const said = (k: string): string | undefined => this.next.get(k) ?? this.always.get(k);
    const paxSize = said("size");
    if (paxSize !== undefined) {
      size = /^\d+$/.test(paxSize) ? Number(paxSize) : NaN;
      if (!Number.isSafeInteger(size)) throw corrupt("a size past what can be");
    }
    const ustar = latin1(h.subarray(257, 263)) === "ustar\0";
    const prefix = ustar ? words(h.subarray(345, 500)) : "";
    const own = words(h.subarray(0, 100));
    const raw = said("GNU.sparse.name") ?? said("path") ?? this.long ?? (prefix ? `${prefix}/${own}` : own);
    const sparse = type === "S" || [...this.next.keys()].some((k) => k.startsWith("GNU.sparse."));
    const real = type === "S" ? numberIn(h.subarray(483, 495)) : Number(said("GNU.sparse.realsize") ?? said("GNU.sparse.size") ?? size);
    this.next = new Map();
    this.long = null;
    // A link or a device has no bytes, whatever its header says; a folder's size is a hint of its room.
    const regular = type === "0" || type === "7" || type === "S";
    const link = /^[12346]$/.test(type);
    const bytes = link || type === "5" ? 0 : padded(size);
    const folder = type === "5" || (regular && /\/$/.test(raw));
    if (regular || link || folder) {
      const path = cleanPath(raw);
      const id = this.seen++;
      if (path && this.entries.length < ENTRIES_MOST) {
        this.entries.push({
          id,
          path,
          kind: folder ? "folder" : link ? "link" : "file",
          size: folder || link ? 0 : sparse && Number.isSafeInteger(real) ? real : size,
          encrypted: false,
          unsupported: sparse && !folder ? "Sparse" : null,
          at: this.at,
        });
      }
    }
    if (type === "S" && h[482] !== 0) {
      this.sparseMore = true;
      this.sparseBytes = bytes;
      return;
    }
    this.pass = bytes;
  }

  /** What was passed over is behind: a name or a PAX record is in. */
  private passed(): void {
    const m = this.meta;
    if (!m) return;
    this.meta = null;
    if (m.type === "L") this.long = words(m.bytes);
    else if (m.type === "g") {
      for (const [k, v] of paxOf(m.bytes)) {
        const was = this.always.get(k);
        this.alwaysHeld += v.length - (was?.length ?? -k.length);
        if (this.alwaysHeld > WORDS_MOST) throw corrupt("names past what can be");
        this.always.set(k, v);
      }
    }
    else if (m.type === "x" || m.type === "X") this.next = paxOf(m.bytes);
  }
}

/** Counts what is read of a tar, and stops past the most there may be. */
async function* counted(pieces: AsyncIterable<Uint8Array>, most: number): AsyncGenerator<Uint8Array, void, undefined> {
  let n = 0;
  for await (const p of pieces) {
    n += p.byteLength;
    if (n > most) throw new ArchiveError("too-large", undefined, n);
    if (p.byteLength) yield p;
  }
}

/** The pieces, and whether they start as gzip does: told by the bytes, as a server may have opened it already. */
async function sniffed(pieces: AsyncGenerator<Uint8Array, void, undefined>): Promise<{ gzip: boolean; all: AsyncGenerator<Uint8Array, void, undefined> }> {
  let head: Uint8Array = new Uint8Array(0);
  while (head.byteLength < 2) {
    const got = await pieces.next();
    if (got.done) break;
    const joined = new Uint8Array(head.byteLength + got.value.byteLength);
    joined.set(head);
    joined.set(got.value, head.byteLength);
    head = joined;
  }
  return {
    gzip: head[0] === 0x1f && head[1] === 0x8b,
    all: (async function* () {
      try {
        if (head.byteLength) yield head;
        yield* pieces;
      } finally {
        await pieces.return();
      }
    })(),
  };
}

/** Lists a tar, gzipped or not, and keeps what it opens to. */
export async function openTar(bytes: AsyncIterable<Uint8Array>, format: ArchiveFormat, opts: { signal?: AbortSignal | null; most?: number; unpackedMost?: number } = {}): Promise<OpenedArchive> {
  const { signal, most = TAR_MOST, unpackedMost = TAR_UNPACKED_MOST } = opts;
  const walk = new TarWalk();
  const blobs: Blob[] = [];
  let run: Uint8Array[] = [];
  let held = 0;
  let total = 0;
  const join = () => {
    if (run.length) blobs.push(new Blob(run as BlobPart[]));
    run = [];
    held = 0;
  };
  try {
    const { gzip, all } = await sniffed(counted(bytes, most));
    for await (const p of gzip ? inflated(all, "gzip", signal) : all) {
      stopIfAsked(signal);
      total += p.byteLength;
      if (total > unpackedMost) throw new ArchiveError("too-large-unpacked");
      walk.push(p);
      run.push(p);
      held += p.byteLength;
      if (held >= JOIN) join();
      // Past its end mark there is only padding, or bytes that are none of its own.
      if (walk.ended) break;
    }
    walk.end();
  } catch (e) {
    throw troubleOf(e);
  }
  join();
  const opened = new Blob(blobs);
  return {
    format,
    entries: walk.entries,
    more: walk.seen > ENTRIES_MOST ? walk.seen : null,
    extract: (e, o) => sliceOf(opened, e as TarEntry, o),
  };
}

async function* sliceOf(opened: Blob, e: TarEntry, opts: ExtractOptions): AsyncGenerator<Uint8Array, void, undefined> {
  if (e.kind !== "file") throw corrupt("no file");
  if (e.unsupported) throw new ArchiveError("unsupported", e.unsupported);
  if (e.size > opts.most) throw new ArchiveError("entry-too-large", undefined, e.size);
  const to = e.at + e.size;
  if (to > opened.size) throw corrupt("the entry is cut short");
  for (let at = e.at; at < to; at += JOIN) {
    stopIfAsked(opts.signal);
    const b = new Uint8Array(await opened.slice(at, Math.min(to, at + JOIN)).arrayBuffer());
    stopIfAsked(opts.signal);
    opts.onProgress?.({ loaded: at - e.at + b.byteLength, total: e.size });
    yield b;
  }
}
