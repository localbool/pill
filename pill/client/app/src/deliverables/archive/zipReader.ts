// A zip read by range: its directory, which stands at its end, then only the entry asked for. A zip of any size lists in
// a few small reads, and is never read whole. ZIP64 (sizes and places past 4 GiB, more than 65,535 entries) is read too.
//
// Every number in it is a stranger's. A place is checked against the file before it is read; the directory is read a
// window at a time and stops at the most listed, whatever count it claims; and an entry's own size is never believed:
// what comes out of the inflater is counted as it comes, and stopped at the most asked for.

import { CARD_DIRECTORY_MOST, DIRECTORY_MOST, ENTRIES_MOST, ArchiveError, stopIfAsked, troubleOf } from "./formats";
import type { ArchiveEntry, ExtractOptions, OpenedArchive, RangeBytes } from "./formats";
import { cleanPath, utf8, zipName } from "./paths";
import { crc32 } from "./crc32";
import { untilAborted } from "../../files/progress";
import { PIECE as FED, TURN_MS, turn } from "../library/inflate";

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const END64 = 0x06064b50;
const LOCATOR64 = 0x07064b50;

const END_BYTES = 22;
const LOCATOR_BYTES = 20;
const END64_BYTES = 56;
const CENTRAL_BYTES = 46;
const LOCAL_BYTES = 30;
/** The end record, the longest comment after it, and the ZIP64 locator and record before it. */
const TAIL = END_BYTES + 0xffff + LOCATOR_BYTES + END64_BYTES;
/** How much of the directory, or of an entry, is asked for at a time. */
const WINDOW = 512 << 10;
const PIECE = 1 << 20;

/** What is read of a zip's own methods by name, where one can't be opened. */
const METHODS: Readonly<Record<number, string>> = { 1: "Shrink", 6: "Implode", 9: "Deflate64", 10: "Implode", 12: "BZIP2", 14: "LZMA", 16: "CMPSC", 18: "TERSE", 19: "LZ77", 93: "Zstandard", 94: "MP3", 95: "XZ", 96: "JPEG", 97: "WavPack", 98: "PPMd" };
const AES = 99;

const corrupt = (what: string) => new ArchiveError("corrupt", what);
const viewOf = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** A 64-bit number, refused past what a number here holds exactly (no file is that large). */
function u64(v: DataView, at: number): number {
  const n = v.getUint32(at + 4, true) * 0x1_0000_0000 + v.getUint32(at, true);
  if (!Number.isSafeInteger(n)) throw corrupt("a size past what can be");
  return n;
}

/** Where an entry's bytes are, beside what the list says of it. */
interface ZipEntry extends ArchiveEntry {
  at: number;
  packed: number;
  method: number;
  crc: number;
}

interface Directory {
  at: number;
  size: number;
  count: number;
  /** What every place in the zip is off by: bytes put before it (a self-extracting one). */
  shift: number;
}

/** `src`, with the bytes from `from` to the file's end answered from `tail`. */
function withTail(src: RangeBytes, tail: Uint8Array, from: number): RangeBytes["read"] {
  return (start, end, signal) => (start >= from ? Promise.resolve(tail.subarray(start - from, end - from)) : src.read(start, end, signal));
}

/** Reads exactly `[start, end)`: a place outside the file, or fewer bytes than asked for, is a zip cut short. */
async function exactly(read: RangeBytes["read"], size: number, start: number, end: number, signal?: AbortSignal | null): Promise<Uint8Array> {
  if (!(start >= 0) || end < start || end > size) throw corrupt("a place outside the file");
  if (end === start) return new Uint8Array(0);
  stopIfAsked(signal);
  const b = await read(start, end, signal);
  stopIfAsked(signal);
  if (b.byteLength !== end - start) throw corrupt("the file is cut short");
  return b;
}

/** The end record's place in `tail`: one whose comment runs to the file's very end, else the last that fits in it. */
function endIn(tail: Uint8Array): number {
  const v = viewOf(tail);
  let fits = -1;
  for (let at = tail.byteLength - END_BYTES; at >= 0; at--) {
    if (v.getUint32(at, true) !== END) continue;
    const to = at + END_BYTES + v.getUint16(at + 20, true);
    if (to === tail.byteLength) return at;
    if (to < tail.byteLength && fits < 0) fits = at;
  }
  return fits;
}

async function findDirectory(read: RangeBytes["read"], size: number, tail: Uint8Array, from: number, signal?: AbortSignal | null): Promise<Directory> {
  const e = endIn(tail);
  if (e < 0) throw corrupt("no directory");
  const v = viewOf(tail);
  const endAt = from + e;
  let count = v.getUint16(e + 10, true);
  let bytes = v.getUint32(e + 12, true);
  let at = v.getUint32(e + 16, true);
  let foot = endAt;
  const disks = v.getUint16(e + 4, true);
  if (e >= LOCATOR_BYTES && v.getUint32(e - LOCATOR_BYTES, true) === LOCATOR64) {
    const locator = endAt - LOCATOR_BYTES;
    const said = u64(v, e - LOCATOR_BYTES + 8);
    // Where the locator says; else, in a zip with bytes put before it, just ahead of the locator.
    let found: DataView | null = null;
    for (const place of [said, locator - END64_BYTES]) {
      if (place < 0 || place + END64_BYTES > locator) continue;
      const r = viewOf(await exactly(read, size, place, place + END64_BYTES, signal));
      if (r.getUint32(0, true) !== END64) continue;
      found = r;
      foot = place;
      break;
    }
    if (!found) throw corrupt("no ZIP64 directory");
    count = u64(found, 32);
    bytes = u64(found, 40);
    at = u64(found, 48);
  } else if (disks !== 0 && disks !== 0xffff) throw corrupt("one part of several");
  if (bytes > foot) throw corrupt("a directory larger than the file");
  const shift = foot - bytes - at;
  if (shift < 0) throw corrupt("a directory past its own end");
  // Bytes between the directory and its end (a signature, say) are no shift where the directory is where it says.
  if (shift > 0 && bytes >= 4) {
    const head = viewOf(await exactly(read, size, at, at + 4, signal));
    if (head.getUint32(0, true) === CENTRAL) return { at, size: bytes, count, shift: 0 };
  }
  return { at: at + shift, size: bytes, count, shift };
}

/** What a header's extra fields say past it: the sizes and place ZIP64 moves there, and Info-ZIP's Unicode name. */
function readExtra(extra: Uint8Array, name: Uint8Array, wide: { size: boolean; packed: boolean; at: boolean }): { size?: number; packed?: number; at?: number; name?: string } {
  const out: { size?: number; packed?: number; at?: number; name?: string } = {};
  const v = viewOf(extra);
  for (let p = 0; p + 4 <= extra.byteLength; ) {
    const id = v.getUint16(p, true);
    const to = p + 4 + v.getUint16(p + 2, true);
    if (to > extra.byteLength) break;
    let q = p + 4;
    if (id === 0x0001) {
      // In this order, and only those the header has no room for.
      for (const k of ["size", "packed", "at"] as const) {
        if (!wide[k] || q + 8 > to) continue;
        out[k] = u64(v, q);
        q += 8;
      }
    } else if (id === 0x7075 && to - q > 5 && v.getUint8(q) === 1 && v.getUint32(q + 1, true) === crc32(name)) {
      // Only while it names the same entry: a tool that renamed one leaves the old field behind.
      out.name = utf8(extra.subarray(q + 5, to)) ?? undefined;
    }
    p = to;
  }
  return out;
}

const S_IFMT = 0xf000;
const S_IFDIR = 0x4000;
/** A link, a pipe, a socket or a device: listed as one, never opened. */
const NOT_FILES: ReadonlySet<number> = new Set([0xa000, 0x1000, 0xc000, 0x2000, 0x6000]);

/** One header of the directory, from `b` at `p`; null for an entry whose name is nothing once cleaned. */
function entryAt(b: Uint8Array, p: number, id: number, shift: number): ZipEntry | null {
  const v = viewOf(b);
  const madeBy = v.getUint8(p + 5);
  const flags = v.getUint16(p + 8, true);
  const method = v.getUint16(p + 10, true);
  const crc = v.getUint32(p + 16, true);
  let packed = v.getUint32(p + 20, true);
  let size = v.getUint32(p + 24, true);
  const nameTo = p + CENTRAL_BYTES + v.getUint16(p + 28, true);
  const extraTo = nameTo + v.getUint16(p + 30, true);
  const attrs = v.getUint32(p + 38, true);
  let at = v.getUint32(p + 42, true);
  const nameBytes = b.subarray(p + CENTRAL_BYTES, nameTo);
  const x = readExtra(b.subarray(nameTo, extraTo), nameBytes, { size: size === 0xffffffff, packed: packed === 0xffffffff, at: at === 0xffffffff });
  size = x.size ?? size;
  packed = x.packed ?? packed;
  at = x.at ?? at;
  const raw = x.name ?? zipName(nameBytes, (flags & 0x800) !== 0);
  const path = cleanPath(raw);
  if (!path) return null;
  const mode = madeBy === 3 || madeBy === 19 ? (attrs >>> 16) & S_IFMT : 0;
  const folder = /[/\\]$/.test(raw) || mode === S_IFDIR || ((attrs & 0x10) !== 0 && size === 0 && packed === 0);
  const encrypted = (flags & 1) !== 0 || method === AES;
  return {
    id,
    path,
    kind: folder ? "folder" : NOT_FILES.has(mode) ? "link" : "file",
    size: folder ? 0 : size,
    encrypted: !folder && encrypted,
    unsupported: folder || encrypted || method === 0 || method === 8 ? null : (METHODS[method] ?? `Method ${method}`),
    at: at + shift,
    packed,
    method,
    crc,
  };
}

/** Lists a zip from its directory alone. `card`: no more of it than a card reads (`directory-too-large` past it). */
export async function openZip(src: RangeBytes, opts: { signal?: AbortSignal | null; card?: boolean } = {}): Promise<OpenedArchive> {
  const { signal } = opts;
  try {
    const size = await src.size(signal);
    if (size < END_BYTES) throw corrupt("too short");
    const from = Math.max(0, size - TAIL);
    const tail = await exactly((a, b, s) => src.read(a, b, s), size, from, size, signal);
    const read = withTail(src, tail, from);
    const dir = await findDirectory(read, size, tail, from, signal);
    if (opts.card && dir.size > CARD_DIRECTORY_MOST) throw new ArchiveError("directory-too-large", undefined, size);

    const entries: ZipEntry[] = [];
    const end = dir.at + dir.size;
    let buf: Uint8Array = new Uint8Array(0);
    let next = dir.at;
    let p = 0;
    let seen = 0;
    /** Whether `n` more bytes of the directory are in hand, read if they are not; false where it has no more. */
    const have = async (n: number): Promise<boolean> => {
      while (buf.byteLength - p < n && next < end) {
        if (next - dir.at >= DIRECTORY_MOST) return false;
        const to = Math.min(end, next + Math.max(WINDOW, n));
        const more = await exactly(read, size, next, to, signal);
        const joined = new Uint8Array(buf.byteLength - p + more.byteLength);
        joined.set(buf.subarray(p));
        joined.set(more, buf.byteLength - p);
        buf = joined;
        p = 0;
        next = to;
      }
      return buf.byteLength - p >= n;
    };
    let stopped = false;
    while (seen < ENTRIES_MOST) {
      if (!(await have(CENTRAL_BYTES))) {
        stopped = next < end;
        if (!stopped && seen < dir.count) throw corrupt("the directory is cut short");
        break;
      }
      const v = viewOf(buf);
      if (v.getUint32(p, true) !== CENTRAL) {
        if (seen < dir.count) throw corrupt("the directory is broken");
        break;
      }
      const whole = CENTRAL_BYTES + v.getUint16(p + 28, true) + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
      if (!(await have(whole))) {
        stopped = next < end;
        if (!stopped) throw corrupt("the directory is cut short");
        break;
      }
      const e = entryAt(buf, p, seen, dir.shift);
      if (e) entries.push(e);
      p += whole;
      seen++;
    }
    const left = stopped || (seen >= ENTRIES_MOST && (dir.count > seen || (await have(CENTRAL_BYTES))));
    return { format: "zip", entries, more: left ? Math.max(dir.count, seen + 1) : null, extract: (e, o) => extractZip(src, size, e as ZipEntry, o) };
  } catch (e) {
    throw troubleOf(e);
  }
}

/** One entry's bytes: found by its own header, inflated as they are read, and checked as they end. */
async function* extractZip(src: RangeBytes, size: number, e: ZipEntry, opts: ExtractOptions): AsyncGenerator<Uint8Array, void, undefined> {
  const { most, signal, onProgress } = opts;
  if (e.kind !== "file") throw corrupt("no file");
  if (e.encrypted) throw new ArchiveError("encrypted");
  if (e.unsupported) throw new ArchiveError("unsupported", e.unsupported);
  // Stored bytes are as many as they open to; squeezed ones never more than a little over it.
  if (e.size > most || e.packed > most + (most >>> 8) + 1024) throw new ArchiveError("entry-too-large", undefined, e.size);
  if (e.method === 0 && e.packed !== e.size) throw corrupt("a stored entry of two sizes");
  let crc = 0;
  let total = 0;
  const count = (b: Uint8Array): Uint8Array => {
    total += b.byteLength;
    if (total > most) throw new ArchiveError("entry-too-large", undefined, total);
    crc = crc32(b, crc);
    onProgress?.({ loaded: total, total: Math.max(e.size, total) });
    return b;
  };
  try {
    const read: RangeBytes["read"] = (a, b, s) => src.read(a, b, s);
    // Its header and its first bytes in one read: a small entry is one read in all.
    const first = await exactly(read, size, e.at, Math.min(size, e.at + LOCAL_BYTES + 1024 + Math.min(e.packed, WINDOW)), signal);
    if (first.byteLength < LOCAL_BYTES) throw corrupt("the entry is cut short");
    const v = viewOf(first);
    if (v.getUint32(0, true) !== LOCAL) throw corrupt("no entry there");
    if (v.getUint16(6, true) & 1) throw new ArchiveError("encrypted");
    const from = LOCAL_BYTES + v.getUint16(26, true) + v.getUint16(28, true);
    if (e.at + from + e.packed > size) throw corrupt("the entry is cut short");
    const packed = async function* (): AsyncGenerator<Uint8Array, void, undefined> {
      const have = first.subarray(Math.min(from, first.byteLength), Math.min(from + e.packed, first.byteLength));
      if (have.byteLength) yield have;
      for (let at = e.at + from + have.byteLength, to = e.at + from + e.packed; at < to; at += PIECE) yield await exactly(read, size, at, Math.min(to, at + PIECE), signal);
    };
    if (e.method === 0) for await (const b of packed()) yield count(b);
    else for await (const b of inflated(packed(), "deflate-raw", signal)) yield count(b);
    if (total !== e.size || crc !== e.crc) throw corrupt("not the bytes it says");
  } catch (err) {
    throw troubleOf(err);
  }
}

/**
 * `pieces` through the browser's own inflater, a piece at a time: no more is read, or held, than what takes it asks for.
 * It is fed a few KB at once, as it unpacks all it is handed before any of it can be counted (a MiB made for it comes to a
 * GiB), and the page has its turn in between (`library/inflate.ts`), so a Cancel is heard.
 * What it can't open is `corrupt`; what failed in reading `pieces` is thrown as it is. Let go early, both ends are.
 */
export async function* inflated(pieces: AsyncIterable<Uint8Array>, how: "deflate-raw" | "gzip", signal?: AbortSignal | null): AsyncGenerator<Uint8Array, void, undefined> {
  const ds = new DecompressionStream(how);
  const into = ds.writable.getWriter();
  const out = ds.readable.getReader();
  into.closed.catch(() => undefined);
  out.closed.catch(() => undefined);
  /** What failed in reading `pieces`, told apart from what the inflater refused. */
  let failed: { e: unknown } | null = null;
  let over = false;
  let since = performance.now();
  const breathe = async () => {
    if (performance.now() - since <= TURN_MS) return;
    await turn();
    since = performance.now();
  };
  const pump = (async () => {
    const it = pieces[Symbol.asyncIterator]();
    try {
      while (!over) {
        let got: IteratorResult<Uint8Array>;
        try {
          got = await it.next();
        } catch (e) {
          failed = { e };
          return void (await into.abort(e).catch(() => undefined));
        }
        // Its own refusal is heard where it is read (`out`).
        if (got.done) return void (await into.close().catch(() => undefined));
        try {
          // Its turn is the page's here too: bytes made to open to nothing would never give it one where they are read.
          for (let i = 0; i < got.value.byteLength && !over && !signal?.aborted; i += FED) {
            await into.write(got.value.subarray(i, i + FED) as BufferSource);
            await breathe();
          }
          if (signal?.aborted) return;
        } catch {
          return;
        }
      }
    } finally {
      await it.return?.();
    }
  })();
  pump.catch(() => undefined);
  try {
    for (;;) {
      stopIfAsked(signal);
      let got: ReadableStreamReadResult<Uint8Array>;
      try {
        const next = out.read() as Promise<ReadableStreamReadResult<Uint8Array>>;
        got = await (signal ? untilAborted(next, signal) : next);
      } catch {
        stopIfAsked(signal);
        // The pump may still be waiting on a read of its own: only what has failed already is known here.
        if (failed) throw (failed as { e: unknown }).e;
        throw corrupt("it can't be inflated");
      }
      if (got.done) break;
      yield got.value;
      await breathe();
    }
    if (failed) throw (failed as { e: unknown }).e;
  } finally {
    over = true;
    await out.cancel().catch(() => undefined);
    await into.abort().catch(() => undefined);
  }
}
