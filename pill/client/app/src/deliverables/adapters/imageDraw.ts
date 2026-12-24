// Whether this browser may draw a picture, by its name and type: what tells a picture's failed address (worth a fresh
// one) from a format it can't draw (never minted again). Pure, so it is tested with no page.

import { RASTER_EXT } from "./routing";
import { mayDrawHeic } from "../../files/fileLinks";

/** Pictures every browser here draws, by name (`RASTER_EXT`'s, SVG, and an animated PNG's own) and by type. */
const WEB_RASTER_EXT = new Set([...RASTER_EXT, "svg", "apng"]);
const WEB_RASTER_MIME = new Set(["image/png", "image/apng", "image/jpeg", "image/jpg", "image/gif", "image/webp", "image/avif", "image/bmp", "image/x-icon", "image/vnd.microsoft.icon", "image/svg+xml"]);
/** Pictures only WebKit draws (`mayDrawHeic`): a phone's HEIC and HEIF, TIFF, and JPEG XL (Safari 17 on). */
const WEBKIT_EXT = new Set(["heic", "heif", "tif", "tiff", "jxl"]);
const WEBKIT_MIME = new Set(["image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence", "image/tiff", "image/jxl"]);
/** Picture files no browser draws, by name: their failure is the format's, never the network's. */
const UNDRAWN_EXT = new Set(["psd", "psb", "jp2", "j2k", "jpx", "exr", "hdr", "tga", "dds", "xcf", "raw", "cr2", "cr3", "nef", "arw", "dng", "orf", "rw2", "raf"]);

/**
 * Whether this browser may draw a picture of this name (`ext`) and type (`mime`), so that its `<img>` failing could be
 * the address (a dropped connection, a ticket run out) and is worth a fresh one (`#38144` P2-1). A web raster (an APNG
 * too), yes; HEIC, HEIF, TIFF and JPEG XL only in WebKit; any other picture type or a known picture file no browser
 * draws, no (never minted again: "can't be shown" at once). A name and type that say nothing (none, or
 * `application/octet-stream`): may.
 */
export function mayDraw(ext: string, mime: string | null | undefined, webkit = mayDrawHeic()): boolean {
  const m = (mime ?? "").split(";")[0]!.trim().toLowerCase();
  if (WEB_RASTER_EXT.has(ext) || WEB_RASTER_MIME.has(m)) return true;
  if (WEBKIT_EXT.has(ext) || WEBKIT_MIME.has(m)) return webkit;
  if (m.startsWith("image/") || UNDRAWN_EXT.has(ext)) return false;
  return true;
}
