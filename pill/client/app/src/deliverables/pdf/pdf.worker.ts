// Pill's PDF engine (`pill-pdf-wasm`, Darkline's `reader-ops` compiled to WebAssembly) in a Web Worker of its own.
// Loaded only when someone edits a PDF or compares two revisions: viewing stays on pdf.js and never fetches this.
// Single-threaded WebAssembly with unshared memory: no SharedArrayBuffer, no COOP/COEP.
//
// Requests are `{ id, method, args }`; answers `{ id, ok: true, result }` or `{ id, ok: false, error, crashed? }`. A
// refusal is the engine's own plain object (`{ code, op_index, message }`). A trap (out of memory, an abort) leaves the
// instance unusable, so the worker says `crashed` and closes itself; the client starts a fresh one.

import init, * as engine from "./wasm/pill_pdf_wasm.js";
import { PDF_METHODS, type PdfMethod } from "./pdfProtocol";

interface Scope {
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
  close(): void;
}

const scope = self as unknown as Scope;
let ready: Promise<unknown> | null = null;
let dead = false;

/** Loads the module once; a load that fails (a network blip) is tried again by the next request. */
const start = () =>
  (ready ??= init({ module_or_path: new URL("./wasm/pill_pdf_wasm_bg.wasm", import.meta.url) }).catch((e: unknown) => {
    ready = null;
    throw e;
  }));

/** The engine's bundled faces (stamps' words are drawn in them; a browser has no system fonts to lend): their URLs. */
const FONT_URLS = import.meta.glob("./wasm/fonts/*.ttf.z", { query: "?url", import: "default", eager: true }) as Record<string, string>;
let fonts: Promise<void> | null = null;

/** The faces fetched and handed to the engine, once, the first time an edit needs them; a failed fetch is tried again next time. */
const loadFonts = () =>
  (fonts ??= Promise.all(
    engine.bundled_font_files().map(async (file) => {
      const url = FONT_URLS[`./wasm/fonts/${file}`];
      if (!url) throw new Error(`a font the engine needs is missing: ${file}`);
      const res = await fetch(url);
      if (!res.ok) throw new Error(`a font did not load (${res.status})`);
      engine.add_bundled_font(file, new Uint8Array(await res.arrayBuffer()));
    }),
  )
    .then(() => undefined)
    .catch((e: unknown) => {
      fonts = null;
      throw e;
    }));

/** Ops whose words are drawn in the bundled faces. */
const needsFonts = (opsJson: string) => /"op":"stamp"/.test(opsJson);

// A trap in a panic is several frames of the panic's own deep, and Chrome keeps ten.
(Error as ErrorConstructor & { stackTraceLimit?: number }).stackTraceLimit = 50;

const isTrap = (e: unknown) => (typeof WebAssembly !== "undefined" && e instanceof WebAssembly.RuntimeError) || e instanceof RangeError;

function run(method: PdfMethod, args: unknown[]): unknown {
  const bytes = (i: number) => args[i] as Uint8Array;
  switch (method) {
    case "engine_version":
      return engine.engine_version();
    case "inspect_pdf":
      return engine.inspect_pdf(bytes(0));
    case "apply_pdf_ops":
      return engine.apply_pdf_ops(bytes(0), String(args[1]));
    case "diff_pdfs":
      return engine.diff_pdfs(bytes(0), bytes(1));
  }
}

scope.onmessage = (event) => {
  const req = event.data as { id?: unknown; method?: unknown; args?: unknown };
  if (typeof req?.id !== "number") return;
  const id = req.id;
  if (dead) return void scope.postMessage({ id, ok: false, crashed: true, error: "the engine stopped" });
  if (typeof req.method !== "string" || !PDF_METHODS.includes(req.method as PdfMethod) || !Array.isArray(req.args)) {
    return void scope.postMessage({ id, ok: false, error: { code: "invalid", message: "not a request the engine takes" } });
  }
  const method = req.method as PdfMethod;
  const args = req.args;
  start()
    .then(() => (method === "apply_pdf_ops" && needsFonts(String(args[1])) && !engine.bundled_fonts_ready() ? loadFonts() : undefined))
    .then(() => {
      const result = run(method, args);
      const out = (result as { bytes?: unknown } | null)?.bytes;
      scope.postMessage({ id, ok: true, result }, out instanceof Uint8Array ? [out.buffer] : []);
    })
    .catch((e: unknown) => {
      if (isTrap(e)) {
        dead = true;
        // The one place the engine's frames can be read. They are numbers: crates/pdf-wasm/scripts/symbols.py names them.
        console.error("The PDF engine stopped", e instanceof Error ? e.stack : e);
        scope.postMessage({ id, ok: false, crashed: true, error: e instanceof Error ? e.message : String(e) });
        scope.close();
        return;
      }
      scope.postMessage({ id, ok: false, error: typeof e === "object" && e !== null && "code" in e ? e : e instanceof Error ? e.message : String(e) });
    });
};
