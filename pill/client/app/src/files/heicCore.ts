// What decodes a phone's photo (HEIC, HEIF): libheif built as WebAssembly (`libheif-js`, LGPL-3.0; see
// THIRD_PARTY_NOTICES.md), loaded by dynamic `import()` only the first time a photo needs it, in a chunk of its own.
// Run in the decode worker (`heic.worker.ts`), and on the page only where it can start no worker (`heicDecode.ts`).

/**
 * The most pixels a photo is decoded at, checked from its header before anything is decoded: its RGBA alone is four
 * bytes a pixel (an iPhone's 48 MP photo, about 195 MB). One larger is not decoded, so never takes the tab down.
 */
export const PIXELS_MOST = 50_000_000;
/** The most bytes a photo is decoded from, as the most a file is read whole to be shown (`MOST` in `threadFile`). */
export const BYTES_MOST = 32 << 20;

/** RGBA pixels, four bytes each, row by row. */
export interface Pixels {
  data: Uint8ClampedArray<ArrayBuffer>;
  width: number;
  height: number;
}

interface HeifImage {
  get_width(): number;
  get_height(): number;
  is_primary(): boolean;
  has_alpha_channel(): boolean;
  display(into: Pixels, done: (out: Pixels | null) => void): void;
  free(): void;
}
interface Libheif {
  HeifDecoder: new () => { decode(data: Uint8Array): HeifImage[] };
}

let lib: Promise<Libheif> | null = null;

/** libheif, loaded once; a load that failed (offline, say) is tried again the next time. */
function libheif(): Promise<Libheif> {
  lib ??= import("libheif-js/libheif-wasm/libheif-bundle.mjs")
    .then((m) => m.default() as Libheif | Promise<Libheif>)
    .catch((err: unknown) => {
      lib = null;
      throw err;
    });
  return lib;
}

/** Lets go of libheif: the next photo makes it afresh (after a decode that never settled, say). */
export function forgetLibheif(): void {
  lib = null;
}

/**
 * A photo's main picture as RGBA pixels, and whether it has transparency; null where it is not one libheif reads
 * (damaged, not a photo), is too large to decode (`PIXELS_MOST`, from its header) or libheif could not be loaded.
 * Never throws.
 */
export async function decodePixels(bytes: Uint8Array): Promise<(Pixels & { alpha: boolean }) | null> {
  let images: HeifImage[] = [];
  try {
    const { HeifDecoder } = await libheif();
    images = new HeifDecoder().decode(bytes);
    const photo = images.find((image) => image.is_primary()) ?? images[0];
    if (!photo) return null;
    const width = photo.get_width();
    const height = photo.get_height();
    if (!(width > 0 && height > 0) || width * height > PIXELS_MOST) return null;
    const shown = await new Promise<Pixels | null>((done) => photo.display({ data: new Uint8ClampedArray(width * height * 4), width, height }, done));
    return shown ? { data: shown.data, width, height, alpha: photo.has_alpha_channel() } : null;
  } catch {
    return null;
  } finally {
    for (const image of images) {
      try {
        image.free();
      } catch {
        // Already let go.
      }
    }
  }
}

/** RGBA pixels as a picture file: a PNG where the photo has transparency, else a JPEG. */
export async function encode(pixels: Uint8ClampedArray<ArrayBuffer>, width: number, height: number, alpha: boolean): Promise<Blob | null> {
  const type = alpha ? "image/png" : "image/jpeg";
  const image = new ImageData(pixels, width, height);
  if (typeof OffscreenCanvas === "function") {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.putImageData(image, 0, 0);
    return canvas.convertToBlob({ type, quality: 0.92 });
  }
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.putImageData(image, 0, 0);
  return new Promise((done) => canvas.toBlob(done, type, 0.92));
}
