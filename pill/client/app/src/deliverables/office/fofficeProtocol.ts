// What crosses between `fofficeClient.ts` (the page) and `foffice.worker.ts` (F-Office, `@f-office/core`, laying a
// `.docx` out as Word prints it, in a worker of its own). Four operations: `open` lays a document out and says its page
// sizes, `render` paints one page and sends its RGBA pixels back as a transferred buffer (no `OffscreenCanvas`, no
// `ImageBitmap`: Chromium and WebKit take it the same way), `close` frees the document, `dispose` frees everything.
// Requests are `{ id, op, ... }`; answers `{ id, ok: true, result }` or `{ id, ok: false, error, crashed? }`.

export const FOFFICE_OPS = ["open", "render", "close", "dispose"] as const;
export type FofficeOp = (typeof FOFFICE_OPS)[number];

export type FofficeRequest =
  | { id: number; op: "open"; bytes: ArrayBuffer; mobile: boolean }
  | { id: number; op: "render"; doc: number; page: number; dpi: number }
  | { id: number; op: "close" }
  | { id: number; op: "dispose" };

/** A page's size in points (1/72 inch). */
export interface FofficePageSize {
  widthPt: number;
  heightPt: number;
}

export interface FofficeOpened {
  /** The worker's number for this document: a render naming any other is refused as stale. */
  doc: number;
  pageCount: number;
  pages: FofficePageSize[];
  /** Families added for this document (from the pack's hashed files alone). */
  fonts: string[];
  /** The WebAssembly memory's size once laid out, in bytes. */
  wasmBytes: number;
  /**
   * Text F-Office could not draw as written: a family with no face, or glyphs no face it holds has (`fontGaps`), or
   * glyphs a pack face draws blank (`officeFonts`'s `blankGlyphGaps`). At most eight.
   */
  fontGaps: string[];
}

/**
 * F-Office's warnings that say text was left out (`text in font X is not drawn`) or drawn as empty boxes (`font X is
 * missing N glyphs`); never its page-border art's (Pill adds no art pictures).
 */
export function fontGaps(warnings: readonly string[]): string[] {
  return warnings.filter((w) => /^text in font .+ is not drawn\b|^font .+ is missing \d+ glyphs?\b/i.test(w)).slice(0, 8);
}

export interface FofficeRendered {
  doc: number;
  page: number;
  width: number;
  height: number;
  /** RGBA, `width * height * 4` bytes, transferred. */
  pixels: ArrayBuffer;
}

export type FofficeReply = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string; crashed?: boolean };

/** What a render answers for a document that is no longer the open one. */
export const STALE_DOC = "stale document";

/** Most pixels one page is painted with: WebKit refuses a canvas past 4096 x 4096 (16.7 MP) on iOS. */
export const FOFFICE_MAX_PIXELS = 4096 * 4096;
export const FOFFICE_MIN_DPI = 48;
export const FOFFICE_MAX_DPI = 192;

/**
 * The resolution to paint a page at: as many device pixels as the page is shown with (Retina at most twice over),
 * never more than `FOFFICE_MAX_PIXELS`. `shownPx` is the page's drawn width in CSS pixels; its natural width is its
 * width in points at 96 per inch.
 */
export function pageDpi(page: FofficePageSize, shownPx: number, devicePixelRatio: number): number {
  const ratio = Math.min(Math.max(Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1, 1), 2);
  const natural = (page.widthPt / 72) * 96;
  const fit = natural > 0 && shownPx > 0 ? Math.min(1, shownPx / natural) : 1;
  return clampDpi(Math.round(96 * ratio * fit), page);
}

/** `dpi` held to `[FOFFICE_MIN_DPI, FOFFICE_MAX_DPI]` and to what keeps the page under `FOFFICE_MAX_PIXELS`. */
export function clampDpi(dpi: number, page: FofficePageSize): number {
  const inches = Math.max(page.widthPt / 72, 0.01) * Math.max(page.heightPt / 72, 0.01);
  const most = Math.floor(Math.sqrt(FOFFICE_MAX_PIXELS / inches));
  const want = Number.isFinite(dpi) ? Math.round(dpi) : 96;
  return Math.max(FOFFICE_MIN_DPI, Math.min(want, FOFFICE_MAX_DPI, most));
}

/** Whether a message is a well-formed request; the reason when it is not. */
export function checkFofficeRequest(data: unknown): { ok: true; req: FofficeRequest } | { ok: false; id: number | null; error: string } {
  if (typeof data !== "object" || data === null) return { ok: false, id: null, error: "not a request" };
  const d = data as Record<string, unknown>;
  const id = typeof d.id === "number" && Number.isInteger(d.id) ? d.id : null;
  if (id === null) return { ok: false, id: null, error: "a request needs an integer id" };
  const int = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0;
  switch (d.op) {
    case "open":
      if (!(d.bytes instanceof ArrayBuffer)) return { ok: false, id, error: "open takes the document's bytes" };
      return { ok: true, req: { id, op: "open", bytes: d.bytes, mobile: d.mobile === true } };
    case "render":
      if (!int(d.doc) || !int(d.page) || typeof d.dpi !== "number" || !Number.isFinite(d.dpi)) return { ok: false, id, error: "render takes a document, a page and a resolution" };
      return { ok: true, req: { id, op: "render", doc: d.doc as number, page: d.page as number, dpi: d.dpi } };
    case "close":
    case "dispose":
      return { ok: true, req: { id, op: d.op } };
    default:
      return { ok: false, id, error: `op ${JSON.stringify(d.op)} is not one the worker takes` };
  }
}

// ------------------------------------------------------------------------------------------------ the worker's host

/** A trap or an allocation failure: the WebAssembly instance must not be used again. */
export const isWasmTrap = (e: unknown): boolean => (typeof WebAssembly !== "undefined" && e instanceof WebAssembly.RuntimeError) || e instanceof RangeError;

/** What `serveFoffice` asks of F-Office (`foffice.worker.ts`; a fake in the tests). */
export interface FofficeEngine {
  open(bytes: Uint8Array, mobile: boolean): Promise<FofficeOpened>;
  render(doc: number, page: number, dpi: number): { result: FofficeRendered; transfer: Transferable[] };
  /** Frees the open document. */
  close(): void;
  /** Frees the document, the renderer and the fonts. */
  dispose(): void;
  /** Drops what a trapped instance holds without freeing it (freeing it could trap again). */
  forget(): void;
}

/** The bits of a worker's global scope the host touches. */
export interface FofficeScope {
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
  close(): void;
}

/**
 * Answers `FofficeRequest`s one at a time, in order, with `engine`. An open with a newer one already waiting is answered
 * as stale and never laid out (five quick Undos lay out one document, not five). A trap (`isTrap`) marks the worker
 * dead: what the instance holds is dropped unfreed, the caller is told `crashed`, the worker closes itself, and any
 * request still arriving is told `crashed` too. Any other error is a plain failure; the worker goes on.
 */
export function serveFoffice(scope: FofficeScope, engine: FofficeEngine, isTrap: (e: unknown) => boolean = isWasmTrap): void {
  let dead = false;
  let latestOpen = -1;
  let queue: Promise<void> = Promise.resolve();
  const handle = async (req: FofficeRequest): Promise<void> => {
    const { id } = req;
    if (dead) {
      scope.postMessage({ id, ok: false, crashed: true, error: "the Pages engine stopped" });
      return;
    }
    try {
      switch (req.op) {
        case "open":
          if (req.id !== latestOpen) {
            scope.postMessage({ id, ok: false, error: STALE_DOC });
            return;
          }
          scope.postMessage({ id, ok: true, result: await engine.open(new Uint8Array(req.bytes), req.mobile) });
          return;
        case "render": {
          const { result, transfer } = engine.render(req.doc, req.page, req.dpi);
          scope.postMessage({ id, ok: true, result }, transfer);
          return;
        }
        case "close":
          engine.close();
          scope.postMessage({ id, ok: true, result: null });
          return;
        case "dispose":
          engine.dispose();
          scope.postMessage({ id, ok: true, result: null });
          scope.close();
          return;
      }
    } catch (e) {
      if (isTrap(e)) {
        dead = true;
        engine.forget();
        scope.postMessage({ id, ok: false, crashed: true, error: e instanceof Error ? e.message : String(e) });
        scope.close();
        return;
      }
      scope.postMessage({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  };
  scope.onmessage = (event) => {
    const checked = checkFofficeRequest(event.data);
    if (!checked.ok) {
      if (checked.id !== null) scope.postMessage({ id: checked.id, ok: false, error: checked.error });
      return;
    }
    if (checked.req.op === "open") latestOpen = checked.req.id;
    const req = checked.req;
    queue = queue.then(() => handle(req));
  };
}
