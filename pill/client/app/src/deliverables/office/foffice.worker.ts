// F-Office (`@f-office/core` 0.9.1, MIT) in a worker of its own: a `.docx` laid out as Word for Windows prints it and
// painted page by page, for the document editor's Pages view (`PaginatedDocView.tsx`). Single-threaded WebAssembly with
// unshared memory: no `SharedArrayBuffer`, no COOP/COEP. The `.wasm` and the fonts are content-hashed files of the build
// (`?url`), fetched only once this worker starts, which only Pages does, and only from this page's origin: the worker's
// `fetch` refuses any other, and any redirect.
//
// Each document is laid out by a renderer of its own, made empty as it opens: fonts a layout misses are added to it from
// the bytes this worker has fetched (each file fetched once per worker, kept as bytes, never as a renderer's face). A
// face kept from an earlier document would draw a later one's family as a fallback (Calibri with Tinos CF) and F-Office
// would then ask for nothing, so its own twin would never be fetched.
//
// Memory is freed as it goes, never left to a collector: each painted page right after its pixels are copied out
// (never when that copy trapped: freeing a trapped page could throw over the trap), the previous document and its
// renderer before the next one opens (never two renderers at once), the document on `close`, and the document, the
// renderer and the fetched fonts on `dispose`. The client ends the worker after `dispose` (and every few documents),
// which gives the WebAssembly memory back whole.
// Requests are answered one at a time, in order, by `serveFoffice` (`fofficeProtocol.ts`), which also turns a trap
// into a dead worker that closes itself.

import { init, Renderer, wasmMemoryBytes, type Document, type OpenOptions } from "@f-office/core";
import wasmUrl from "@f-office/core/wasm?url";
import arimoCf from "./fonts/ArimoCF-Regular.ttf?url";
import caladeaBold from "./fonts/Caladea-Bold.woff2?url";
import caladea from "./fonts/Caladea-Regular.woff2?url";
import carlito from "./fonts/Carlito-Regular.woff2?url";
import celebornCfBold from "./fonts/CelebornCF-Bold.ttf?url";
import celebornCf from "./fonts/CelebornCF-Regular.ttf?url";
import intosCfBold from "./fonts/IntosCF-Bold.ttf?url";
import intosCf from "./fonts/IntosCF-Regular.ttf?url";
import intosDisplayCf from "./fonts/IntosDisplayCF-Regular.ttf?url";
import liberationMono from "./fonts/LiberationMono-Regular.woff2?url";
import tinosCf from "./fonts/TinosCF-Regular.ttf?url";
import { clampDpi, fontGaps, isWasmTrap, serveFoffice, STALE_DOC, type FofficeEngine, type FofficeOpened, type FofficeRendered, type FofficeScope } from "./fofficeProtocol";
import { blankGlyphGaps, createOfficeFontSource, officeFontPlan, sameOrigin, workerOrigin, type OfficeFontNeed } from "./officeFonts";

interface Scope extends FofficeScope {
  fetch: typeof fetch;
  location: { origin: string; href: string };
}

const scope = self as unknown as Scope;
// This page's origin, even where WebKit says `"null"` in a module worker under `capacitor://localhost` or
// `tauri://localhost`: taken from the worker's own address then. Empty (nothing fetched) when neither names one.
const origin = workerOrigin(scope.location);

/** The pack's files as this build names them (`assets/<name>-<hash>.<ext>`). */
const FONT_URLS: Readonly<Record<string, string>> = {
  "ArimoCF-Regular.ttf": arimoCf,
  "Caladea-Bold.woff2": caladeaBold,
  "Caladea-Regular.woff2": caladea,
  "Carlito-Regular.woff2": carlito,
  "CelebornCF-Bold.ttf": celebornCfBold,
  "CelebornCF-Regular.ttf": celebornCf,
  "IntosCF-Bold.ttf": intosCfBold,
  "IntosCF-Regular.ttf": intosCf,
  "IntosDisplayCF-Regular.ttf": intosDisplayCf,
  "LiberationMono-Regular.woff2": liberationMono,
  "TinosCF-Regular.ttf": tinosCf,
};

// Nothing in this worker reaches another origin, not the engine's font CDN, not anything a document names, and no
// redirect can take a request there.
const ownFetch = scope.fetch.bind(scope);
scope.fetch = ((input: RequestInfo | URL, initArg?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!sameOrigin(url, origin)) return Promise.reject(new TypeError("Pages fetches from this origin only"));
  return ownFetch(input, { ...initArg, redirect: "error" });
}) as typeof fetch;

const fonts = createOfficeFontSource(origin, FONT_URLS, (url, initArg) => scope.fetch(url, initArg));
/** Pack files the renderer has been given for this document. */
const added = new Set<string>();
let ready: Promise<void> | null = null;
let renderer: Renderer | null = null;
let doc: Document | null = null;
let docId = 0;

/** Loads the module once; a failed load (offline) is tried again by the next request, never kept. */
const start = () =>
  (ready ??= init(wasmUrl).catch((e: unknown) => {
    ready = null;
    throw e;
  }));

/**
 * A new, empty renderer for the next document: the one before is freed first (with what it was given), so two are never
 * in memory at once. Fonts come back from the bytes already fetched, as this document's layout asks for them.
 */
async function freshRenderer(): Promise<Renderer> {
  await start();
  const old = renderer;
  renderer = null;
  added.clear();
  old?.free?.();
  renderer = new Renderer();
  return renderer;
}

function freeDoc(): void {
  const d = doc;
  doc = null;
  d?.free?.();
}

/** Most layouts of one document: the first, and again after each round of fonts it was missing. */
const LAYOUTS_MOST = 4;

const engine: FofficeEngine = {
  async open(bytes: Uint8Array, mobile: boolean): Promise<FofficeOpened> {
    // The document before goes first, whatever happens to this one, and then its renderer.
    freeDoc();
    const r = await freshRenderer();
    const options: OpenOptions = { target: "word-win", limits: mobile ? "mobile" : "default" };
    // Laid out with no font; then the twins of the families that layout did not draw (from the bytes fetched, or fetched
    // now), and again, until nothing the pack holds is missing. Only fonts a document asks for are ever fetched.
    const families: string[] = [];
    let d: Document | null = r.openDocx(bytes, options);
    let gaps: string[] = [];
    try {
      for (let round = 1; round < LAYOUTS_MOST; round++) {
        const missed = d.fontNeeds() as OfficeFontNeed[];
        const files = officeFontPlan(missed, added, d.warnings());
        let gained = 0;
        for (const file of files) {
          const b = await fonts.bytes(file);
          if (!b) continue;
          r.addFont(b);
          added.add(file);
          gained += 1;
        }
        if (gained === 0) break;
        families.push(...missed.map((n) => n.family ?? "").filter(Boolean));
        const stale: Document = d;
        d = null;
        stale.free?.();
        d = r.openDocx(bytes, options);
      }
      // F-Office draws a pack face's empty glyph as a space and says nothing: said here for the nine characters of
      // OFFICE_BLANK_GLYPHS (٪, ۔, ؉, ؊, ؍, ؞, ﷺ, ﷻ, ₿ in Arimo CF and Tinos CF), at most nine searches and only when one of
      // them drew. Their ~200 other empty glyphs (Armenian, …) are locked on disk by the test, not searched for here.
      const laidOut: Document = d;
      const warned = laidOut.warnings();
      const count = (char: string) => laidOut.search(char, { caseSensitive: true, maxResults: 999 }).length;
      gaps = [...fontGaps(warned), ...blankGlyphGaps(warned, count)].slice(0, 8);
    } catch (e) {
      // A trapped instance's objects are dropped, not freed (`forget`).
      if (!isWasmTrap(e)) d?.free?.();
      throw e;
    }
    doc = d;
    docId += 1;
    const pages = d.pageSizes().map((p) => ({ widthPt: p.width, heightPt: p.height }));
    return { doc: docId, pageCount: d.pageCount(), pages, fonts: families, wasmBytes: wasmMemoryBytes(), fontGaps: gaps };
  },

  render(id: number, page: number, dpi: number): { result: FofficeRendered; transfer: Transferable[] } {
    const d = doc;
    if (!d || id !== docId) throw new Error(STALE_DOC);
    const size = d.pageSizes()[page];
    if (!size) throw new Error(`no page ${page + 1}`);
    const img = d.renderPage(page, clampDpi(dpi, { widthPt: size.width, heightPt: size.height }));
    let trapped = false;
    let width = 0;
    let height = 0;
    let pixels: ArrayBuffer;
    try {
      width = img.width;
      height = img.height;
      const px = img.pixels;
      // A copy out of WebAssembly memory already; sliced only when it is a view on a larger buffer.
      pixels = px.byteOffset === 0 && px.byteLength === px.buffer.byteLength ? (px.buffer as ArrayBuffer) : (px.buffer.slice(px.byteOffset, px.byteOffset + px.byteLength) as ArrayBuffer);
    } catch (e) {
      trapped = isWasmTrap(e);
      throw e;
    } finally {
      // Never freed after a trap, and a free that throws never takes the place of what was thrown.
      if (!trapped) {
        try {
          img.free?.();
        } catch {
          // The page is dropped with the worker.
        }
      }
    }
    return { result: { doc: id, page, width, height, pixels }, transfer: [pixels] };
  },

  close(): void {
    freeDoc();
  },

  dispose(): void {
    freeDoc();
    const r = renderer;
    renderer = null;
    r?.free?.();
    added.clear();
    fonts.clear();
  },

  forget(): void {
    doc = null;
    renderer = null;
    added.clear();
  },
};

serveFoffice(scope, engine);
