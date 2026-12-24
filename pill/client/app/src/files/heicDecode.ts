// A phone's photo (HEIC, HEIF) this browser cannot draw, decoded here as a last resort: after the browser itself
// (Safari) and the JPEG preview a machine made of it, where neither is there (a hub or node with no converter).
// Decoded by libheif (`heicCore.ts`) in a worker of its own (`heic.worker.ts`), started only the first time a photo
// needs it, so the page's thread never runs the decode; ended once it has been idle a while (`HEIC_TIMING.idleMs`),
// so the memory libheif took (tens to hundreds of MB for a large photo) goes with it, and ended at once where a
// decode never answers (`HEIC_TIMING.decodeMs`) or the worker fails: the next photo starts a fresh one. Where no
// worker can be started at all, decoded on the page, given the same time.

import { BYTES_MOST, decodePixels, encode, forgetLibheif } from "./heicCore";

export { BYTES_MOST, PIXELS_MOST } from "./heicCore";

/**
 * How long the worker is kept with nothing to decode before it is ended, and how long one photo may take before it is
 * given up (the worker ended with it): both in milliseconds.
 */
export const HEIC_TIMING = { idleMs: 30_000, decodeMs: 30_000 };

/** What is used of a `Worker`. */
interface DecodeWorker {
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onmessageerror: ((event: unknown) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
}

/** What the worker answers: a picture file (or null), or the RGBA it could not encode itself. */
interface Answer {
  id?: unknown;
  blob?: unknown;
  pixels?: unknown;
  width?: unknown;
  height?: unknown;
  alpha?: unknown;
}

let worker: DecodeWorker | null = null;
let idle: ReturnType<typeof setTimeout> | null = null;
let seq = 0;
/** Photos asked for and not yet answered. */
let waiting = 0;
/** The decode under way: one at a time, so two large photos never hold their pixels at once. */
let queue: Promise<unknown> = Promise.resolve();

function spawn(): DecodeWorker {
  return new Worker(new URL("./heic.worker.ts", import.meta.url), { type: "module", name: "pill-heic-decode" }) as unknown as DecodeWorker;
}

/** Ends the worker, and with it all the memory it holds; the next photo starts another. */
function end(): void {
  if (idle !== null) clearTimeout(idle);
  idle = null;
  const w = worker;
  worker = null;
  if (!w) return;
  w.onmessage = null;
  w.onerror = null;
  w.onmessageerror = null;
  try {
    w.terminate();
  } catch {
    // Already gone.
  }
}

/**
 * A HEIC or HEIF photo's main picture, decoded here: a JPEG (a PNG where it has transparency) the browser draws, or
 * null where it is not one libheif reads (damaged, not a photo), is too large to decode (`BYTES_MOST`, `PIXELS_MOST`),
 * took longer than `HEIC_TIMING.decodeMs`, or libheif could not be loaded. One at a time. Never throws.
 *
 * `signal`: the open that asked for it (`threadFile.ts`). Aborted (a newer open, the member moved on), it answers null
 * at once; one still waiting its turn is dropped, never decoded, so a stale photo never holds up the one asked for now.
 * One already in the worker runs to its end (ending the worker would throw away libheif, loaded at a cost) and its
 * picture is let go.
 */
export function decodeHeic(data: Blob | Uint8Array, opts: { signal?: AbortSignal } = {}): Promise<Blob | null> {
  const { signal } = opts;
  const size = data instanceof Uint8Array ? data.byteLength : data.size;
  if (size === 0 || size > BYTES_MOST || signal?.aborted) return Promise.resolve(null);
  waiting++;
  if (idle !== null) clearTimeout(idle);
  idle = null;
  const done = queue.then(() => (signal?.aborted ? null : decodeOne(data, signal))).catch(() => null);
  queue = done.then(() => {
    if (--waiting === 0 && worker) idle = setTimeout(end, HEIC_TIMING.idleMs);
  });
  if (!signal) return done;
  // The asker is answered at once when it is aborted; the queue still waits on the decode itself.
  return new Promise((resolve) => {
    const drop = () => resolve(null);
    signal.addEventListener("abort", drop, { once: true });
    void done.then((out) => {
      signal.removeEventListener("abort", drop);
      resolve(signal.aborted ? null : out);
    });
  });
}

async function decodeOne(data: Blob | Uint8Array, signal?: AbortSignal): Promise<Blob | null> {
  // Bytes read from a Blob are this module's own, handed to the worker; a caller's are copied to it.
  const own = !(data instanceof Uint8Array);
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(await data.arrayBuffer());
  // Stopped while its bytes were read: never handed to the worker.
  if (signal?.aborted) return null;
  if (typeof Worker === "function") {
    let w: DecodeWorker | null = null;
    try {
      w = worker ??= spawn();
    } catch {
      // No worker to be had here: decoded on the page.
    }
    if (w) return inWorker(w, bytes, own);
  }
  return onPage(bytes);
}

/** One photo, in the worker: its answer, or null where it fails or takes too long (and the worker is ended). */
function inWorker(w: DecodeWorker, bytes: Uint8Array, own: boolean): Promise<Blob | null> {
  const id = ++seq;
  return new Promise((resolve) => {
    let settled = false;
    const settle = (out: Blob | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(out);
    };
    const fail = () => {
      if (worker === w) end();
      settle(null);
    };
    const timer = setTimeout(fail, HEIC_TIMING.decodeMs);
    w.onmessage = (event) => {
      const m = (event.data ?? {}) as Answer;
      if (m.id !== id) return;
      if (m.pixels instanceof ArrayBuffer && typeof m.width === "number" && typeof m.height === "number") {
        encode(new Uint8ClampedArray(m.pixels), m.width, m.height, m.alpha === true).then(settle, () => settle(null));
        return;
      }
      settle(m.blob instanceof Blob ? m.blob : null);
    };
    w.onerror = fail;
    w.onmessageerror = fail;
    try {
      const whole = own && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength;
      w.postMessage({ id, bytes }, whole ? [bytes.buffer as ArrayBuffer] : []);
    } catch {
      fail();
    }
  });
}

/** One photo, on the page (no worker to be had): given the same time, after which libheif is made afresh. */
async function onPage(bytes: Uint8Array): Promise<Blob | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((done) => {
    timer = setTimeout(() => {
      forgetLibheif();
      done(null);
    }, HEIC_TIMING.decodeMs);
  });
  const decoded = decodePixels(bytes).then((shown) => (shown ? encode(shown.data, shown.width, shown.height, shown.alpha) : null));
  try {
    return await Promise.race([decoded, late]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
