// A screenshot WebKit pastes as nothing: macOS's HDR screenshots (`captureHDR`) put only HEIC and TIFF on the
// clipboard, and Safari, a Safari web app and the desktop app (WKWebView) then give the page a paste whose types say
// `Files` with no file, no item and no words. The picture is still there for an editable area: let the paste go on,
// with the focus moved for that moment into a hidden one (the trap), and WebKit hands it the picture as markup
// (`<img src="data:image/tiff;base64,…">`) on its `beforeinput`. That insertion is always cancelled (nothing lands in
// the page); the pictures are read from its markup, the focus and the caret go back where they were at once, and each
// picture is given back as a file on its way: made a PNG where it is a TIFF or a HEIC (what every browser and model
// reads), decoded after the paste's own turn.

import { filesOf, nameFor } from "./pastedFiles";

/** A paste whose types say it carries files, with no file, no item and no words: WebKit's HDR screenshot. */
export function isGhostFilePaste(data: DataTransfer | null | undefined): boolean {
  if (!data) return false;
  if (!Array.from(data.types ?? []).includes("Files")) return false;
  if (filesOf(data).length) return false;
  if ((data.getData("text/plain") ?? "").trim()) return false;
  return !(data.getData("text/html") ?? "").trim();
}

// ------------------------------------------------------------------------------------------------- reading pictures

/** Raster pictures read from a paste: nothing else (never SVG, a document that can carry scripts). */
const RASTER = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/tiff", "image/x-tiff", "image/heic", "image/heif", "image/bmp", "image/avif"]);
/** Pictures every browser and vision model reads as they are: kept byte for byte. */
const UNIVERSAL = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

/** The most pictures one paste gives, and the largest one drawn again as a PNG (pixels: a 200 MB canvas at most). */
const MOST_IMAGES = 20;
const MOST_PIXELS = 50_000_000;
const DECODE_MS = 5_000;

/** A `data:` address of a picture in base64: its type, and where its base64 starts. */
const DATA_IMAGE = /^data:(image\/[a-z0-9.+-]+)((?:;[a-z0-9.+=-]+)*);base64,/i;

/** The type a `data:` address names, when it is a raster picture in base64; else null. */
function rasterType(src: string): string | null {
  const m = DATA_IMAGE.exec(src);
  const mime = m?.[1]!.toLowerCase();
  return mime && RASTER.has(mime) ? mime : null;
}

/** The raster `data:` addresses among `srcs`, once each, in order: web, file, script and SVG addresses left out. */
export function dataImageUris(srcs: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of srcs) {
    const src = (raw ?? "").trim();
    if (!rasterType(src) || out.includes(src)) continue;
    out.push(src);
    if (out.length >= MOST_IMAGES) break;
  }
  return out;
}

/**
 * The raster pictures pasted markup carries as `data:` addresses. Read with `DOMParser` (an inert document: nothing in
 * it loads or runs, and it never touches the page); where there is none (no page), its `<img src>` attributes are read
 * as text.
 */
export function extractDataUriImages(html: string | null | undefined): string[] {
  if (!html || !html.includes("data:")) return [];
  if (typeof DOMParser !== "undefined") {
    try {
      const doc = new DOMParser().parseFromString(html, "text/html");
      return dataImageUris(Array.from(doc.querySelectorAll("img[src]")).map((i) => i.getAttribute("src") ?? ""));
    } catch {
      return [];
    }
  }
  const srcs: string[] = [];
  const img = /<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
  for (let m = img.exec(html); m; m = img.exec(html)) srcs.push(m[1] ?? m[2] ?? m[3] ?? "");
  return dataImageUris(srcs);
}

/** Base64 to bytes: the platform's own decoder where there is one, else `atob`. Throws on base64 that does not read. */
function fromBase64(b64: string): Uint8Array {
  const native = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64;
  if (typeof native === "function") return native(b64);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** A raster `data:` picture's type (`image/x-tiff` read as `image/tiff`) and bytes; null for anything else, or base64 that does not read. */
export function decodeBase64Image(uri: string | null | undefined): { mime: string; bytes: Uint8Array } | null {
  const src = (uri ?? "").trim();
  const type = rasterType(src);
  if (!type) return null;
  const mime = type === "image/x-tiff" ? "image/tiff" : type;
  const b64 = src.slice(DATA_IMAGE.exec(src)![0].length).replace(/\s+/g, "");
  if (!b64 || b64.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return null;
  try {
    const bytes = fromBase64(b64);
    return bytes.length ? { mime, bytes } : null;
  } catch {
    return null;
  }
}

/** Draws a picture the browser can read again as a PNG; null where it cannot (no page, an unread type, too large). */
export type Transcode = (bytes: Uint8Array, mime: string) => Promise<Blob | null>;

/** The browser's own decoder: the picture on a canvas, the canvas as a PNG. Null on any failure, never a throw. */
export const transcodeToPng: Transcode = async (bytes, mime) => {
  if (typeof Image === "undefined" || typeof document === "undefined" || typeof URL?.createObjectURL !== "function") return null;
  let url = "";
  try {
    url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
    const img = new Image();
    const loaded = await new Promise<boolean>((res) => {
      const t = setTimeout(() => res(false), DECODE_MS);
      img.onload = () => (clearTimeout(t), res(true));
      img.onerror = () => (clearTimeout(t), res(false));
      img.src = url;
    });
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (!loaded || !w || !h || w * h > MOST_PIXELS) return null;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0);
    return await new Promise<Blob | null>((res) => {
      const t = setTimeout(() => res(null), DECODE_MS);
      try {
        canvas.toBlob((b) => (clearTimeout(t), res(b && b.size ? b : null)), "image/png");
      } catch {
        clearTimeout(t);
        res(null);
      }
    });
  } catch {
    return null;
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
};

/**
 * A `data:` picture as a file to upload: PNG, JPEG, WebP and GIF as they are; anything else (TIFF, HEIC, BMP, AVIF)
 * drawn again as `pasted-image.png`, or kept as it is when the browser cannot read it, so it is attached all the same.
 */
export async function dataUriToFile(uri: string, transcode: Transcode = transcodeToPng): Promise<File | null> {
  const got = decodeBase64Image(uri);
  if (!got) return null;
  const { mime, bytes } = got;
  const raw = () => new File([bytes as BlobPart], nameFor(mime), { type: mime });
  if (UNIVERSAL.has(mime)) return raw();
  let png: Blob | null = null;
  try {
    png = await transcode(bytes, mime);
  } catch {
    png = null;
  }
  return png ? new File([png], "pasted-image.png", { type: "image/png" }) : raw();
}

/**
 * Each `data:` picture as a file on its way, in order, one promise each: decoded in a task of its own after this turn
 * (never inside the paste's events), null for one that does not read. Never rejects.
 */
export function fileWorks(uris: readonly string[], transcode: Transcode = transcodeToPng): Promise<File | null>[] {
  return uris.slice(0, MOST_IMAGES).map(
    (u) =>
      new Promise<File | null>((res) => {
        setTimeout(() => void dataUriToFile(u, transcode).then(res, () => res(null)), 0);
      }),
  );
}

/** Every `data:` picture as a file, in order; those that do not read left out. */
export async function filesFromDataUris(uris: readonly string[], transcode: Transcode = transcodeToPng): Promise<File[]> {
  return settledFiles(fileWorks(uris, transcode));
}

/** The files a paste's pictures came to, in order, those that did not read left out. */
export async function settledFiles(works: readonly Promise<File | null>[]): Promise<File[]> {
  const files = await Promise.all(works.map((w) => w.catch(() => null)));
  return files.filter((f): f is File => !!f);
}

// ---------------------------------------------------------------------------------------------------------- the trap

/** How long the trap waits for WebKit to hand it the picture: it does so in the same turn as the paste. */
export const TRAP_MS = 100;

/** Pastes already taken: one paste seen by the composer and by the page is captured once. */
const handled = new WeakSet<Event>();
/** The capture still waiting, if any: a new paste ends it first. */
let armed: { cancel: () => void } | null = null;
let trapEl: HTMLElement | null = null;

/**
 * Where the trap is put while a paste is read: inside an open window the focus is in (a modal one makes the rest
 * inert), else the page. Out of the page the rest of the time, so no window marks it inert and nothing finds it.
 */
const HOSTS = 'dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"]';

function trapIn(host: Element): HTMLElement {
  if (!trapEl) {
    const t = document.createElement("div");
    t.setAttribute("contenteditable", "true");
    t.setAttribute("data-pill-paste-trap", "");
    t.setAttribute("tabindex", "-1");
    t.setAttribute("spellcheck", "false");
    // No on-screen keyboard brought up for the moment it has the focus (an iPad pasting from the Mac).
    t.setAttribute("inputmode", "none");
    t.style.cssText = "position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden;";
    trapEl = t;
  }
  // Marked inert by a modal window opened while it stood elsewhere, it would take no focus.
  trapEl.removeAttribute("inert");
  if (trapEl.parentNode !== host) host.appendChild(trapEl);
  return trapEl;
}

/**
 * A ghost file paste (`isGhostFilePaste`) captured: the focus moved into the hidden trap for the paste to land in, and
 * the pictures WebKit hands it read. `onFiles` is called once, in the same turn as the paste's `beforeinput` and after
 * the focus and the caret are back, with one promise per picture (in order; null for one that does not read), so the
 * caller can stand a loading chip for each where the caret was. Never called when the paste holds no picture.
 *
 * True when it is taken: the caller then lets no one else have the paste (`stopPropagation`), and never
 * `preventDefault`s it, which would stop WebKit handing the picture over. The trap's own insertion is always
 * cancelled; a key pressed while it waits, or `TRAP_MS` passing, ends it, the focus and the caret given back.
 */
export function captureGhostFilePaste(e: ClipboardEvent, onFiles: (works: Promise<File | null>[]) => void, opts: { transcode?: Transcode; waitMs?: number } = {}): boolean {
  if (handled.has(e)) return false;
  if (e.defaultPrevented || !isGhostFilePaste(e.clipboardData)) return false;
  if (typeof document === "undefined" || !document.body) return false;
  handled.add(e);
  // A capture still waiting (two pastes at once): ended, its focus given back, before this one reads where it is.
  armed?.cancel();

  const prevActive = document.activeElement as HTMLElement | null;
  const sel = typeof getSelection === "function" ? getSelection() : null;
  let prevRange: Range | null = null;
  try {
    prevRange = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).cloneRange() : null;
  } catch {
    prevRange = null;
  }
  const host = prevActive && prevActive !== document.body ? (prevActive.closest?.(HOSTS) ?? document.body) : document.body;
  const trap = trapIn(host);
  trap.textContent = "";

  let done = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const restore = () => {
    const s = typeof getSelection === "function" ? getSelection() : null;
    // A field keeps its own caret, given back with the focus.
    const field = prevActive instanceof HTMLInputElement || prevActive instanceof HTMLTextAreaElement;
    const caretBack = (): boolean => {
      try {
        if (!s || field || !prevRange?.startContainer.isConnected || !prevRange.endContainer.isConnected) return false;
        s.removeAllRanges();
        s.addRange(prevRange);
        return true;
      } catch {
        return false; // A range gone stale: the caret stays where focusing put it.
      }
    };
    const atCaret = () => {
      const r = s && s.rangeCount > 0 ? s.getRangeAt(0) : null;
      return !!r && !!prevRange && r.startContainer === prevRange.startContainer && r.startOffset === prevRange.startOffset && r.endContainer === prevRange.endContainer && r.endOffset === prevRange.endOffset;
    };
    const inTrap = () => !!s && s.rangeCount > 0 && trap.contains(s.getRangeAt(0).startContainer);
    // Only while the trap still has it: a focus the member moved meanwhile is theirs.
    const active = document.activeElement;
    if (active && active !== trap && active !== document.body) {
      if (inTrap()) s!.removeAllRanges();
      return;
    }
    // The caret first, then the focus: an editable area focused with no caret in it puts one at its start, and an
    // editor reads that as it takes the focus, before any caret put back after (a chip stood at once would go there).
    caretBack();
    try {
      if (prevActive && prevActive !== document.body && prevActive.isConnected && typeof prevActive.focus === "function") prevActive.focus({ preventScroll: true });
      else trap.blur();
    } catch {
      // A node that cannot take the focus back: left where it is.
    }
    // Focusing moved it after all: back once more.
    if (!field && prevRange && !atCaret()) caretBack();
    if (inTrap()) s!.removeAllRanges();
  };
  /** Ends the capture once: its listeners and wait gone, the focus and the caret back, the trap out of the page. */
  const end = (): boolean => {
    if (done) return false;
    done = true;
    clearTimeout(timer);
    trap.removeEventListener("beforeinput", onBeforeInput);
    trap.removeEventListener("keydown", onKeyDown);
    trap.textContent = "";
    if (armed === handle) armed = null;
    restore();
    trap.remove();
    return true;
  };
  const onBeforeInput = (ev: Event) => {
    const ie = ev as InputEvent;
    // Nothing is ever put in the trap: not the paste's markup (a web picture in it would load), not a key's letter.
    ie.preventDefault();
    const uris = ie.inputType === "insertFromPaste" ? extractDataUriImages(ie.dataTransfer?.getData("text/html") ?? "") : [];
    if (!end() || !uris.length) return;
    onFiles(fileWorks(uris, opts.transcode));
  };
  // A key while it waits (a WebKit that sent no paste): the focus goes back before the key does anything.
  const onKeyDown = () => void end();
  const handle = { cancel: () => void end() };
  trap.addEventListener("beforeinput", onBeforeInput);
  trap.addEventListener("keydown", onKeyDown);
  armed = handle;

  try {
    trap.focus({ preventScroll: true });
    const r = document.createRange();
    r.selectNodeContents(trap);
    r.collapse(true);
    const s = getSelection();
    s?.removeAllRanges();
    s?.addRange(r);
  } catch {
    // Handled below: the trap does not have the focus.
  }
  if (document.activeElement !== trap) {
    // The focus would not move (an inert page, a focus held elsewhere): nothing to capture, nothing changed.
    handle.cancel();
    return false;
  }
  timer = setTimeout(handle.cancel, opts.waitMs ?? TRAP_MS);
  return true;
}
