// An archive's bytes, wherever they are: held on this device (a Blob), read by range over a pill.link line (`HeldRange`),
// or on the hub's stream address (HTTP `Range`, its ticket minted again when it runs out, a gateway's hiccup tried again:
// `pdfRange.ts`'s reader). One way to read them all: a part of them (a zip), or from start to end (a tar).

import { RETRY_DELAYS_MS, RangeReader, parseContentRange, statusTransient } from "../adapters/pdfRange";
import type { PdfSource, RangeFetch } from "../adapters/pdfRange";
import { isTicketAddress, readRanOut } from "../adapters/remint";
import { keepHeldRange, localFileOf, localRangeOf } from "../localBytes";
import type { HeldRange } from "../localBytes";
import { lengthOf, untilAborted } from "../../files/progress";
import type { OnProgress } from "../../files/progress";
import { ArchiveError, stopIfAsked } from "./formats";
import type { RangeBytes } from "./formats";

/** A server that answers a part with the whole file is read so only where the file is small: never a large archive whole. */
const WHOLE_MOST = 8 << 20;

export interface ArchiveSourceOptions {
  /** A fresh address for the file when the one read from ran out (the host's `remintFileUrl`). */
  remint?: (() => Promise<string | null>) | null;
  /** Whether one may be asked for now, the address that ran out `ageMs` old (`remint.ts` `rangeMayRemint`). */
  mayRemint?: (ageMs: number) => boolean;
  /** The page's `fetch` unless said (the tests). */
  fetch?: RangeFetch;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * `fetch` for parts alone, let go unread where the answer is not the part asked for: the whole of a large file, a part that
 * does not say which it is, or one that says it is longer. What is read of the rest is counted as it comes (`pdfRange.ts`).
 */
const partsOnly =
  (get: RangeFetch): RangeFetch =>
  async (url, init) => {
    const res = await get(url, init);
    const size = lengthOf(res);
    if (res.status === 200 ? size !== null && size <= WHOLE_MOST : res.status !== 206) return res;
    const asked = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init.headers).get("Range") ?? "");
    const said = parseContentRange(res.headers.get("Content-Range"));
    if (res.status === 206 && asked && said && said.start === Number(asked[1]) && said.end <= Number(asked[2]) && (size === null || size <= said.end - said.start + 1)) return res;
    await res.body?.cancel().catch(() => undefined);
    throw new ArchiveError("dropped", "the server gives no parts of a file");
  };

export class ArchiveSource implements RangeBytes {
  /** The address read from now. */
  private at: string;
  private readonly opts: ArchiveSourceOptions;
  private http: RangeReader | null = null;
  private opened: Promise<PdfSource> | null = null;
  private readonly get: RangeFetch;
  private closed = false;
  /** How many ask for a fresh address now. */
  private minting = 0;
  /** What the address names where it is held on this device: had from here on, though the address is let go of. */
  private file: Blob | null = null;
  private range: HeldRange | null = null;
  /** How many keep it readable past its view (`keep`), and what holds its range read open meanwhile. */
  private keeping = 0;
  private hold: (() => void) | null = null;

  constructor(url: string, opts: ArchiveSourceOptions = {}) {
    this.opts = opts;
    this.at = url;
    this.take(url);
    this.get = opts.fetch ?? ((u, init) => fetch(u, init));
  }

  get url(): string {
    return this.at;
  }

  /** Whether this source is asking for a fresh address now: the host's own changes under it, and is no other file. */
  get reminting(): boolean {
    return this.minting > 0;
  }

  /**
   * The file's address changed (minted again by the host, or by this source's own asking): read from it from now on. One
   * held on this device (a range read over pill.link) is never the HTTP reader's: what it was reading is read from there.
   */
  adopt(url: string): void {
    if (!url || url === this.at) return;
    this.take(url);
    if (isTicketAddress(url)) this.http?.adopt(url);
  }

  /**
   * A fresh address asked of the host, and read from as soon as it comes: asked by a read whose ticket ran out, and by Try
   * again, as the way to the hub may be another by now. Null when none came. The host says the same address by `adopt`,
   * before this or after it, and either order leaves it the one read from.
   */
  async remint(): Promise<string | null> {
    this.minting++;
    try {
      const url = (await this.opts.remint?.().catch(() => null)) ?? null;
      if (url) this.adopt(url);
      return url;
    } finally {
      this.minting--;
    }
  }

  private take(url: string): void {
    this.at = url;
    this.file = localFileOf(url);
    this.range = localRangeOf(url);
    // The new one held before the old is let go: never a moment with neither.
    const was = this.hold;
    this.hold = this.keeping > 0 ? keepHeldRange(url) : null;
    was?.();
  }

  /**
   * Keeps it readable until the returned function runs, though its view closes it or lets go of its address meanwhile: a
   * file of the archive on its way to being saved.
   */
  keep(): () => void {
    if (this.keeping++ === 0) this.hold = keepHeldRange(this.at);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      if (--this.keeping > 0) return;
      this.hold?.();
      this.hold = null;
      if (this.closed) this.http?.abort();
    };
  }

  /** Lets go of every read, once nothing keeps it. What is held on this device is its holder's to let go of. */
  close(): void {
    this.closed = true;
    if (this.keeping === 0) this.http?.abort();
  }

  /** An address held on this device is read from here or not at all: never fetched, though what it named is gone. */
  private fetched(): string {
    if (!isTicketAddress(this.at)) throw new ArchiveError("dropped", "what it is read from was let go of");
    return this.at;
  }

  private reader(): RangeReader {
    if (this.closed && this.keeping === 0) throw new DOMException("Closed", "AbortError");
    const { mayRemint, sleep } = this.opts;
    return (this.http ??= new RangeReader(this.fetched(), { fetch: partsOnly(this.get), wholeMost: WHOLE_MOST, remint: this.opts.remint ? () => this.remint() : null, ...(mayRemint ? { mayRemint } : {}), ...(sleep ? { sleep } : {}) }));
  }

  /** The first part, which says how large the file is: read once, for every read that waits on it. */
  private first(): Promise<PdfSource> {
    this.fetched();
    const mine = (this.opened ??= this.reader().open());
    // One that failed is not kept: Try again reads it anew.
    mine.catch(() => void (this.opened === mine && (this.opened = null)));
    return mine;
  }

  /** `read` from an address; where that fails and the file is held on this device by now (`adopt`), `held` in its place. */
  private async orHeld<T>(read: () => Promise<T>, held: () => Promise<T>, signal?: AbortSignal | null): Promise<T> {
    try {
      return await read();
    } catch (e) {
      stopIfAsked(signal);
      if (!this.file && !this.range) throw e;
      return held();
    }
  }

  async size(signal?: AbortSignal | null): Promise<number> {
    stopIfAsked(signal);
    const { file, range } = this;
    if (file) return file.size;
    if (range) return (await range.probe(signal)).size;
    const far = async () => {
      const f = await waited(this.first(), signal);
      return f.kind === "range" ? f.total : f.data.byteLength;
    };
    return this.orHeld(far, () => this.size(signal), signal);
  }

  async read(start: number, end: number, signal?: AbortSignal | null): Promise<Uint8Array> {
    stopIfAsked(signal);
    const { file, range } = this;
    if (file) return new Uint8Array(await file.slice(start, end).arrayBuffer());
    if (range) return range.readRange(start, end, signal);
    const far = async () => {
      const f = await waited(this.first(), signal);
      if (f.kind === "whole") return f.data.subarray(start, end);
      if (end <= f.initial.byteLength) return f.initial.subarray(start, end);
      return this.reader().read(start, end, signal);
    };
    return this.orHeld(far, () => this.read(start, end, signal), signal);
  }

  /**
   * All of it, in order, a piece at a time. Past `most` it is refused (`too-large`) as soon as its size is known: before
   * a byte of it is asked for over a line, and with its body let go unread from an address.
   */
  async *pieces(most: number, signal: AbortSignal, onProgress?: OnProgress): AsyncGenerator<Uint8Array, void, undefined> {
    stopIfAsked(signal);
    const fits = (size: number) => {
      if (size > most) throw new ArchiveError("too-large", undefined, size);
    };
    const { file, range } = this;
    if (file) {
      fits(file.size);
      yield* read(file.stream(), file.size, signal, onProgress);
      return;
    }
    if (range) {
      const { size } = await range.probe(signal);
      fits(size);
      const whole = await range.readAll(signal, onProgress);
      stopIfAsked(signal);
      yield* read(whole.stream(), whole.size, signal);
      return;
    }
    const res = await this.orHeld<Response | null>(() => this.whole(signal), async () => null, signal);
    if (!res) return yield* this.pieces(most, signal, onProgress);
    const size = lengthOf(res);
    if (size !== null && size > most) {
      await res.body?.cancel().catch(() => undefined);
      fits(size);
    }
    if (!res.body) throw new ArchiveError("dropped", "no body");
    yield* read(res.body, size, signal, onProgress);
  }

  /** The whole file's answer: its address minted again once if it ran out, a gateway's hiccup or a dropped line tried again. */
  private async whole(signal: AbortSignal): Promise<Response> {
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const since = Date.now();
    let minted = false;
    for (let i = 0; ; ) {
      stopIfAsked(signal);
      let res: Response | null = null;
      try {
        res = await this.get(this.fetched(), { credentials: "omit", signal });
      } catch (e) {
        stopIfAsked(signal);
        if (!(e instanceof TypeError) || i >= RETRY_DELAYS_MS.length) throw e;
      }
      if (res?.ok) return res;
      await res?.body?.cancel().catch(() => undefined);
      if (res && readRanOut(res.status)) {
        if (minted || !this.opts.remint || this.opts.mayRemint?.(Date.now() - since) === false) throw new ArchiveError("dropped", `it did not load (${res.status})`);
        minted = true;
        if (!(await untilAborted(this.remint(), signal))) throw new ArchiveError("dropped", `it did not load (${res.status})`);
        continue;
      }
      if (res && !statusTransient(res.status)) throw new ArchiveError("dropped", `it did not load (${res.status})`);
      if (i >= RETRY_DELAYS_MS.length) throw new ArchiveError("dropped", `it did not load (${res?.status})`);
      await sleep(RETRY_DELAYS_MS[i++]!);
    }
  }
}

const waited = <T>(p: Promise<T>, signal?: AbortSignal | null): Promise<T> => (signal ? untilAborted(p, signal) : p);

/** A stream's pieces, said as they come in; let go of where its reader stops early. */
async function* read(stream: ReadableStream<Uint8Array>, total: number | null, signal: AbortSignal, onProgress?: OnProgress): AsyncGenerator<Uint8Array, void, undefined> {
  const reader = stream.getReader();
  let loaded = 0;
  try {
    for (;;) {
      stopIfAsked(signal);
      const { done, value } = await untilAborted(reader.read(), signal);
      if (done) return;
      loaded += value.byteLength;
      onProgress?.({ loaded, total: total !== null && total >= loaded ? total : null });
      yield value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
