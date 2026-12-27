// The codes a camera's picture holds, read on this device alone: by the browser's own reader where it has one
// (`BarcodeDetector`: Chrome and Edge on Android, ChromeOS and macOS), else by a small decoder that comes with the app
// (`qr`, a chunk of its own: Safari, Firefox, Chrome on Windows and Linux). No picture leaves the page, nothing is kept.

/** The text of every code in the frame a video shows now: none while it shows nothing. */
export type QrReader = (video: HTMLVideoElement) => Promise<string[]>;

/** The part of the Shape Detection API used here, which TypeScript's DOM does not know. */
interface Detector {
  detect(from: HTMLVideoElement): Promise<{ rawValue: string }[]>;
}
type DetectorClass = { new (options: { formats: string[] }): Detector; getSupportedFormats(): Promise<string[]> };

/** A frame is there to be read. */
const shows = (v: HTMLVideoElement): boolean => v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0;

/** The browser's own reader, or null where it has none that reads QR codes (an Android phone without Google's services says so here). */
async function ownReader(): Promise<QrReader | null> {
  const Made = (globalThis as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
  if (!Made) return null;
  try {
    if (!(await Made.getSupportedFormats()).includes("qr_code")) return null;
    const detector = new Made({ formats: ["qr_code"] });
    return async (video) => (shows(video) ? (await detector.detect(video)).map((c) => c.rawValue).filter(Boolean) : []);
  } catch {
    return null;
  }
}

/** The longest side (px) a frame is read at: a pairing code a third of the frame wide is still 4 px a module. */
const WHOLE = 800;
/** The side (px) of the middle, read as the camera gave it: a small code, or one held far off. */
const MIDDLE = 640;

/** What is read of a `width` x `height` frame: the whole of it, brought down to `WHOLE`, or its middle, never enlarged. */
export function partOf(width: number, height: number, middle: boolean): { x: number; y: number; w: number; h: number; scale: number } {
  if (!middle) return { x: 0, y: 0, w: width, h: height, scale: Math.min(1, WHOLE / Math.max(width, height)) };
  const side = Math.min(MIDDLE, width, height);
  return { x: Math.round((width - side) / 2), y: Math.round((height - side) / 2), w: side, h: side, scale: 1 };
}

/** The decoder that comes with the app: the whole frame and its middle, in turn. */
async function appReader(): Promise<QrReader> {
  const { decodeQR } = await import("qr/decode.js");
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("no canvas to read a code from");
  let middle = true;
  return async (video) => {
    if (!shows(video)) return [];
    middle = !middle;
    const p = partOf(video.videoWidth, video.videoHeight, middle);
    const width = Math.max(1, Math.round(p.w * p.scale));
    const height = Math.max(1, Math.round(p.h * p.scale));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx.drawImage(video, p.x, p.y, p.w, p.h, 0, 0, width, height);
    try {
      return [decodeQR(ctx.getImageData(0, 0, width, height))].filter(Boolean);
    } catch {
      // It throws for a frame with no code in it, which is nearly all of them.
      return [];
    }
  };
}

/** A reader for this browser. Its own may be there and still not work (macOS says so only as it reads): the app's then. */
export async function qrReader(): Promise<QrReader> {
  let read = await ownReader();
  if (!read) return appReader();
  let own = true;
  return async (video) => {
    try {
      return await read!(video);
    } catch (e) {
      if (!own) throw e;
      own = false;
      read = await appReader();
      return read(video);
    }
  };
}
