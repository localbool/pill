// The HEIC decode worker (Vite `worker: { format: "es" }`), started by `heicDecode.ts` with
// `new Worker(new URL("./heic.worker.ts", import.meta.url), { type: "module" })`: a chunk of its own, fetched only when
// a photo first needs decoding, so libheif's WebAssembly runs (and holds its memory) off the page's thread, and goes
// with the worker when it is ended.
//
// Asked `{ id, bytes }`, one photo at a time; answers `{ id, blob }` (the JPEG or PNG, made here where this browser
// draws in a worker; null where the photo is not decoded), or `{ id, pixels, width, height, alpha }` (its RGBA, handed
// over, for the page to encode) where it cannot.

import { decodePixels, encode } from "./heicCore";

interface Scope {
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

const scope = self as unknown as Scope;

scope.onmessage = (event) => {
  const { id, bytes } = (event.data ?? {}) as { id?: unknown; bytes?: unknown };
  if (typeof id !== "number" || !(bytes instanceof Uint8Array)) return;
  void (async () => {
    const shown = await decodePixels(bytes);
    if (!shown) return scope.postMessage({ id, blob: null });
    if (typeof OffscreenCanvas === "function") {
      const blob = await encode(shown.data, shown.width, shown.height, shown.alpha).catch(() => null);
      return scope.postMessage({ id, blob });
    }
    scope.postMessage({ id, pixels: shown.data.buffer, width: shown.width, height: shown.height, alpha: shown.alpha }, [shown.data.buffer]);
  })().catch(() => scope.postMessage({ id, blob: null }));
};
