// The main thread's handle on `wasm.worker.ts` (Pill Office's `crates/office` engine as WebAssembly): typed calls, a
// typed refusal, and crash recovery. The module is built with `panic = "abort"`, so a trap (a panic, running out of
// memory) poisons its instance for good: every call waiting on it is rejected with a `WasmWorkerCrashedError`, the
// worker is ended and the next call starts a fresh one. The engine keeps nothing between calls, so nothing is lost with
// it: the staged operations and the document they make live on the main thread, in the editor's session and its
// journal (`opJournal.ts`).

import type { WasmMethod } from "./wasmProtocol";
import type { DocumentInspection, CapabilityMap, OfficeChangeSet, OperationBatch, OperationOutcome, RefusalCode, RefusalShape } from "./officeTypes";
import "../../i18n/catalogs/en/deliverables";
import { t } from "../../i18n/t";

/** The engine's instance stopped (a trap, an error, no answer in time): the call may be tried again on a fresh one. */
export class WasmWorkerCrashedError extends Error {
  readonly crashed = true;
  constructor(message = t("deliverables.engine.stopped")) {
    super(message);
    this.name = "WasmWorkerCrashedError";
  }
}

/** The engine refused: nothing was changed. `code` says why, `opIndex` which staged operation. */
export class OfficeRefusal extends Error {
  readonly code: RefusalCode;
  readonly opIndex: number | null;
  readonly op: string | null;
  constructor(r: RefusalShape) {
    super(r.message);
    this.name = "OfficeRefusal";
    this.code = r.code;
    this.opIndex = typeof r.op_index === "number" ? r.op_index : null;
    this.op = r.op ?? null;
  }
}

export function isEngineUnavailable(e: unknown): e is WasmEngineUnavailableError {
  return typeof e === "object" && e !== null && (e as { unavailable?: unknown }).unavailable === true;
}

export function isWasmCrash(e: unknown): e is WasmWorkerCrashedError {
  return typeof e === "object" && e !== null && (e as { crashed?: unknown }).crashed === true;
}

export function isRefusal(e: unknown): e is OfficeRefusal {
  return e instanceof OfficeRefusal;
}

/** What the client needs of a `Worker`. */
export interface WasmWorker {
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
  onmessageerror?: ((event: unknown) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
}

export type WasmWorkerFactory = () => WasmWorker;

/** How long one call may take before the engine is taken for stuck, ended and started again. */
export const WASM_CALL_TIMEOUT_MS = 60_000;

/** The default factory: the module worker, a chunk of its own fetched when an Office file first opens. */
export function wasmModuleWorker(): WasmWorker {
  return new Worker(new URL("./wasm.worker.ts", import.meta.url), { type: "module", name: "pill-office-wasm" }) as unknown as WasmWorker;
}

/**
 * How a worker ended: an error event (its script or module failed), a trap while its module loaded (`startTrap`), a
 * trap on a call's input after it loaded (`trap`), no answer in time, or an unreadable message.
 */
type EndKind = "error" | "startTrap" | "trap" | "timeout" | "messageerror";

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> | null };

export const WASM_WORDS = {
  get unavailable() { return t("deliverables.engine.unavailable"); },
  get keepsStopping() { return t("deliverables.engine.keepsStopping"); },
  get noAnswer() { return t("deliverables.engine.noAnswer"); },
} as const;

/** The engine could not start (its script or module would not load, or it trapped on every start): tried again after a pause. */
export class WasmEngineUnavailableError extends Error {
  readonly unavailable = true;
  constructor(message: string = WASM_WORDS.unavailable) {
    super(message);
    this.name = "WasmEngineUnavailableError";
  }
}

/**
 * Workers in a row that may fail to start (an error event, or a trap while the module loads) before the client stops
 * starting new ones for a while. A trap on one call's input, once loaded, is never a failed start.
 */
export const WASM_MOST_FAILED_STARTS = 3;
/** How long the client waits, after that, before it tries one more start. */
export const WASM_RETRY_PAUSE_MS = 30_000;

export class OfficeWasmClient {
  private worker: WasmWorker | null = null;
  /** The current worker has answered a call (a result or a refusal, never a trap): it started. */
  private answered = false;
  private seq = 0;
  /** Calls waiting, in the order sent: the worker answers them in order, so only the first one's clock runs. */
  private pending = new Map<number, Pending>();
  private closed = false;
  private crashListeners = new Set<(e: WasmWorkerCrashedError) => void>();
  private failedStarts = 0;
  /** Why the last failed start failed: what a call refused during the pause is told. */
  private lastFailedStart: EndKind = "error";
  private pausedUntil = 0;
  /** Workers started after a crash. */
  respawns = 0;

  constructor(
    private readonly factory: WasmWorkerFactory = wasmModuleWorker,
    private readonly timeoutMs = WASM_CALL_TIMEOUT_MS,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Calls `fn` whenever a started engine crashes (a fresh worker starts with the next call). Returns the remover. */
  onCrash(fn: (e: WasmWorkerCrashedError) => void): () => void {
    this.crashListeners.add(fn);
    return () => this.crashListeners.delete(fn);
  }

  private spawn(): WasmWorker {
    const w = this.factory();
    w.onmessage = (e) => this.onMessage(w, e.data);
    w.onerror = (e) => this.crash(w, "error", new WasmWorkerCrashedError(e?.message ? `The Office engine stopped: ${e.message}` : undefined));
    w.onmessageerror = () => this.crash(w, "messageerror", new WasmWorkerCrashedError());
    this.worker = w;
    this.answered = false;
    return w;
  }

  /**
   * Ends a worker that crashed and fails what waited on it. No worker is started here: the next call starts one, so a
   * worker whose script cannot load (a tab left open across an update, offline) or that traps on every call never
   * loops. A worker that ends before answering one call by an error event (it never loaded) or a trap while its module
   * loaded (`startTrap`) counts as a failed start; past `WASM_MOST_FAILED_STARTS` in a row, calls are refused as
   * unavailable until a pause has passed. A trap on a call's input once the module loaded is a crash, never a failed
   * start: it says the engine starts (the count goes back to 0), so an edit that always panics fails alone and never
   * pauses every Office file on the page (Review 1 N1). A slow first call that times out is no failed start either: it
   * is said as a crash. Only a worker that had answered tells the crash listeners. A stale worker's word is ignored.
   */
  private crash(w: WasmWorker, kind: EndKind, error: WasmWorkerCrashedError): void {
    if (this.worker !== w) return;
    const started = this.answered;
    this.worker = null;
    w.onmessage = null;
    w.onerror = null;
    w.onmessageerror = null;
    try {
      w.terminate();
    } catch {
      // Already gone.
    }
    const failedStart = !started && (kind === "error" || kind === "startTrap");
    if (started || kind === "trap") this.failedStarts = 0;
    else if (failedStart) {
      this.lastFailedStart = kind;
      if (++this.failedStarts >= WASM_MOST_FAILED_STARTS) this.pausedUntil = this.now() + WASM_RETRY_PAUSE_MS;
    }
    this.failAll(failedStart && kind === "error" ? new WasmEngineUnavailableError() : error);
    if (this.closed || !started) return;
    for (const fn of [...this.crashListeners]) fn(error);
  }

  /** Starts the first waiting call's clock: the worker answers in order, so a call queued behind others never times out early. */
  private armHead(w: WasmWorker): void {
    const head = this.pending.entries().next();
    if (head.done) return;
    const [id, p] = head.value;
    if (p.timer !== null) return;
    p.timer = setTimeout(() => {
      if (this.pending.has(id)) this.crash(w, "timeout", new WasmWorkerCrashedError(WASM_WORDS.noAnswer));
    }, this.timeoutMs);
  }

  call(method: WasmMethod, args: unknown[], transfer: Transferable[] = []): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("The Office engine was closed"));
    if (!this.worker && this.failedStarts >= WASM_MOST_FAILED_STARTS) {
      if (this.now() < this.pausedUntil) return Promise.reject(new WasmEngineUnavailableError(this.lastFailedStart === "startTrap" ? WASM_WORDS.keepsStopping : WASM_WORDS.unavailable));
      // One more try after the pause; it fails straight back to a pause if it cannot start either.
      this.failedStarts = WASM_MOST_FAILED_STARTS - 1;
    }
    let w = this.worker;
    if (!w) {
      if (this.seq > 0) this.respawns += 1;
      w = this.spawn();
    }
    const worker = w;
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, timer: null });
      this.armHead(worker);
      worker.postMessage({ id, method, args }, transfer);
    });
  }

  /** Bytes are copied before they cross, so the caller's stay usable. */
  private bytesCall(method: WasmMethod, byteArgs: Uint8Array[], rest: unknown[] = []): Promise<unknown> {
    const copies = byteArgs.map((b) => b.slice());
    return this.call(method, [...copies, ...rest], copies.map((c) => c.buffer));
  }

  engineVersion(): Promise<string> {
    return this.call("engine_version", []) as Promise<string>;
  }
  inspectDocument(bytes: Uint8Array): Promise<DocumentInspection> {
    return this.bytesCall("inspect_document", [bytes]) as Promise<DocumentInspection>;
  }
  inspectCapabilities(bytes: Uint8Array): Promise<CapabilityMap> {
    return this.bytesCall("inspect_capabilities", [bytes]) as Promise<CapabilityMap>;
  }
  applyOperationsDetailed(bytes: Uint8Array, batch: OperationBatch): Promise<OperationOutcome> {
    return this.bytesCall("apply_operations_detailed", [bytes], [JSON.stringify(batch)]) as Promise<OperationOutcome>;
  }
  diffDocuments(before: Uint8Array, after: Uint8Array): Promise<OfficeChangeSet> {
    return this.bytesCall("diff_documents", [before, after]) as Promise<OfficeChangeSet>;
  }
  createBlank(kind: "xlsx" | "docx" | "pptx"): Promise<Uint8Array> {
    return this.call("create_blank", [kind]) as Promise<Uint8Array>;
  }
  targetHash(bytes: Uint8Array, target: object): Promise<string> {
    return this.bytesCall("target_hash", [bytes], [JSON.stringify(target)]) as Promise<string>;
  }
  /** A presentation copy made only to be drawn (placeholders given whole boxes); null when the bytes draw as they are. */
  renderCopy(bytes: Uint8Array): Promise<Uint8Array | null> {
    return this.bytesCall("render_copy", [bytes]) as Promise<Uint8Array | null>;
  }

  destroy(): void {
    this.closed = true;
    const w = this.worker;
    this.worker = null;
    if (w) {
      w.onmessage = null;
      w.onerror = null;
      w.onmessageerror = null;
      w.terminate();
    }
    this.failAll(new Error("The Office engine was closed"));
    this.crashListeners.clear();
  }

  private failAll(error: Error): void {
    for (const p of this.pending.values()) {
      if (p.timer !== null) clearTimeout(p.timer);
      p.reject(error);
    }
    this.pending.clear();
  }

  private onMessage(w: WasmWorker, msg: unknown): void {
    if (this.worker !== w || typeof msg !== "object" || msg === null) return;
    const m = msg as { id?: unknown; ok?: boolean; result?: unknown; error?: unknown; crashed?: boolean; atStart?: boolean };
    if (typeof m.id !== "number") return;
    // A trap's word is no answer. One while the module loads (`atStart`) is a failed start, so a module that traps on
    // every start trips the pause rather than starting worker after worker; one on a call's input is that call's crash.
    if (m.crashed) {
      this.crash(w, m.atStart === true ? "startTrap" : "trap", new WasmWorkerCrashedError(typeof m.error === "string" ? `The Office engine stopped: ${m.error}` : undefined));
      return;
    }
    // A result or a refusal says the engine started: a crash after it is a crash, not a failed start.
    this.answered = true;
    this.failedStarts = 0;
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    if (p.timer !== null) clearTimeout(p.timer);
    if (m.ok) p.resolve(m.result);
    else p.reject(toError(m.error));
    this.armHead(w);
  }
}

/** A worker's error as a typed refusal when it is one, else a plain error. */
export function toError(e: unknown): Error {
  if (typeof e === "object" && e !== null && typeof (e as RefusalShape).code === "string" && typeof (e as RefusalShape).message === "string") return new OfficeRefusal(e as RefusalShape);
  return new Error(typeof e === "string" && e ? e : "The Office engine failed");
}

let shared: OfficeWasmClient | null = null;

/** The page's one engine client, started on first use. */
export function sharedOfficeWasm(): OfficeWasmClient {
  return (shared ??= new OfficeWasmClient());
}

export const OFFICE_MEDIA_TYPES = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
} as const;

/** A new, blank workbook, document or deck, written by the engine itself. */
export async function createBlankOffice(kind: "xlsx" | "docx" | "pptx", client: OfficeWasmClient = sharedOfficeWasm()): Promise<Blob> {
  const bytes = await client.createBlank(kind);
  return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: OFFICE_MEDIA_TYPES[kind] });
}
