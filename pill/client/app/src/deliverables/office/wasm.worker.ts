// Pill Office's engine (`pill-office-wasm`, the `crates/office` writer) in a Web Worker of its own: a plain ES module
// worker, single-threaded WebAssembly with unshared memory, so no `SharedArrayBuffer` and no COOP/COEP. The `.wasm` is
// fetched lazily from here alone (`new URL(…, import.meta.url)`): nothing of it is in the page's first chunk, and the
// build serves a brotli copy (`.wasm.br`) beside it.
//
// Requests are `{ id, method, args }`; answers `{ id, ok: true, result }` or `{ id, ok: false, error, crashed? }`. A
// refusal is the engine's own plain object (`{ code, op_index, op, message }`). The module is built with
// `panic = "abort"`: a trap (a Rust panic, running out of memory) leaves the instance unusable, so the worker says
// `crashed` and closes itself; the client starts a fresh one. A trap while the module loads (`start()`) also says
// `atStart`: only those (and the worker's error events) count as failed starts toward the client's page-wide pause; a
// trap on one edit's input never pauses the other Office files on the page.

import init, * as office from "./wasm/pill_office_wasm.js";
import { WASM_METHODS, type WasmMethod } from "./wasmProtocol";

interface Scope {
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
  close(): void;
}

const scope = self as unknown as Scope;
let ready: Promise<unknown> | null = null;
let dead = false;

/** Loads the module once; a load that fails (a network blip) is tried again by the next request, never kept. */
const start = () =>
  (ready ??= init({ module_or_path: new URL("./wasm/pill_office_wasm_bg.wasm", import.meta.url) }).catch((e: unknown) => {
    ready = null;
    throw e;
  }));

// A trap in a panic is several frames of the panic's own deep, and Chrome keeps ten.
(Error as ErrorConstructor & { stackTraceLimit?: number }).stackTraceLimit = 50;

/** A trap or an allocation failure: the instance must not be used again. */
const isTrap = (e: unknown) => (typeof WebAssembly !== "undefined" && e instanceof WebAssembly.RuntimeError) || e instanceof RangeError;

function run(method: WasmMethod, args: unknown[]): unknown {
  const bytes = (i: number) => args[i] as Uint8Array;
  switch (method) {
    case "engine_version":
      return office.engine_version();
    case "inspect_document":
      return office.inspect_document(bytes(0));
    case "inspect_capabilities":
      return office.inspect_capabilities(bytes(0));
    case "apply_operations_detailed":
      return office.apply_operations_detailed(bytes(0), String(args[1]));
    case "diff_documents":
      return office.diff_documents(bytes(0), bytes(1));
    case "create_blank":
      return office.create_blank(String(args[0]));
    case "target_hash":
      return office.target_hash(bytes(0), String(args[1]));
    case "render_copy":
      return office.render_copy(bytes(0)) ?? null;
  }
}

scope.onmessage = (event) => {
  const req = event.data as { id?: unknown; method?: unknown; args?: unknown };
  if (typeof req?.id !== "number") return;
  const id = req.id;
  if (dead) {
    scope.postMessage({ id, ok: false, crashed: true, error: "the engine stopped" });
    return;
  }
  if (typeof req.method !== "string" || !WASM_METHODS.includes(req.method as WasmMethod) || !Array.isArray(req.args)) {
    scope.postMessage({ id, ok: false, error: { code: "invalid", message: "not a request the engine takes" } });
    return;
  }
  const method = req.method as WasmMethod;
  const args = req.args;
  // Set once the module has loaded: a trap before it is the engine failing to start, after it a trap on this input.
  let loaded = false;
  start().then(
    () => {
      loaded = true;
      // Each step of the call has its own catch, so every request gets one answer and never waits out the client's
      // timeout: the engine's call (a trap after the load is never a failed start), then the reply itself.
      let result: unknown;
      try {
        result = run(method, args);
      } catch (e) {
        fail(id, e, loaded);
        return;
      }
      const out = result instanceof Uint8Array ? result : (result as { bytes?: unknown } | null)?.bytes;
      try {
        scope.postMessage({ id, ok: true, result }, out instanceof Uint8Array ? [out.buffer] : []);
      } catch (e) {
        // A result that cannot be sent back (not cloneable, a buffer already moved) is this call's failure, as text.
        answer({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    },
    (e: unknown) => fail(id, e, loaded),
  );
};

/** One answer, never a throw: an answer that cannot be sent at all is said as plain text instead. */
function answer(message: { id: number; ok: false; error: unknown; crashed?: true; atStart?: boolean }) {
  try {
    scope.postMessage(message);
  } catch (e) {
    const { id, crashed, atStart } = message;
    scope.postMessage({ id, ok: false, ...(crashed ? { crashed, atStart } : {}), error: e instanceof Error ? e.message : String(e) });
  }
}

/** A call that failed: a trap ends the worker (`atStart` only before the module loaded); anything else is said. */
function fail(id: number, e: unknown, loaded: boolean) {
  if (isTrap(e)) {
    dead = true;
    // The one place the engine's frames can be read. They are numbers: crates/pdf-wasm/scripts/symbols.py names them.
    console.error("The Office engine stopped", e instanceof Error ? e.stack : e);
    answer({ id, ok: false, crashed: true, atStart: !loaded, error: e instanceof Error ? e.message : String(e) });
    scope.close();
    return;
  }
  // A refusal is a plain object; anything else (a failed fetch of the module) is said as text.
  answer({ id, ok: false, error: typeof e === "object" && e !== null && "code" in e ? e : e instanceof Error ? e.message : String(e) });
}
