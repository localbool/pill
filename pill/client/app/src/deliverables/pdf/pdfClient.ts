// The main thread's handle on `pdf.worker.ts`: typed calls, a typed refusal, and crash recovery. A trap poisons the
// worker's instance, so every call waiting on it is rejected with `PdfEngineCrashedError`, the worker is ended and the
// next call starts a fresh one. The engine keeps nothing between calls: the staged edits and the document they make
// live on this side (`pdfEditSession.ts`), so a crash loses nothing.

import type { PdfMethod } from "./pdfProtocol";
import type { PdfApplied, PdfDiff, PdfInspection, PdfOp, PdfRefusalCode, PdfRefusalShape } from "./pdfTypes";
import "../../i18n/catalogs/en/deliverables";
import { t } from "../../i18n/t";

export const PDF_ENGINE_WORDS = {
  get stopped() { return t("deliverables.engine.pdfStopped"); },
  get noAnswer() { return t("deliverables.engine.pdfNoAnswer"); },
  get unavailable() { return t("deliverables.engine.pdfUnavailable"); },
  closed: "The PDF editor was closed",
  get failed() { return t("deliverables.engine.pdfFailed"); },
} as const;

export class PdfEngineCrashedError extends Error {
  readonly crashed = true;
  constructor(message: string = PDF_ENGINE_WORDS.stopped) {
    super(message);
    this.name = "PdfEngineCrashedError";
  }
}

/** The engine refused: nothing was changed. */
export class PdfRefusal extends Error {
  readonly code: PdfRefusalCode;
  readonly opIndex: number | null;
  constructor(r: PdfRefusalShape) {
    super(r.message);
    this.name = "PdfRefusal";
    this.code = r.code;
    this.opIndex = typeof r.op_index === "number" ? r.op_index : null;
  }
}

export const isPdfRefusal = (e: unknown): e is PdfRefusal => e instanceof PdfRefusal;
export const isPdfCrash = (e: unknown): e is PdfEngineCrashedError => typeof e === "object" && e !== null && (e as { crashed?: unknown }).crashed === true;

/** What the client needs of a `Worker`. */
export interface PdfWorker {
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
  onmessageerror?: ((event: unknown) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
}

export type PdfWorkerFactory = () => PdfWorker;

/** One call's limit before the engine is taken for stuck (a large redaction rewrites the whole file). */
export const PDF_CALL_TIMEOUT_MS = 120_000;
/** Workers in a row that may fail to start before calls are refused for a pause. */
export const PDF_MOST_FAILED_STARTS = 3;
export const PDF_RETRY_PAUSE_MS = 30_000;

export function pdfModuleWorker(): PdfWorker {
  return new Worker(new URL("./pdf.worker.ts", import.meta.url), { type: "module", name: "pill-pdf-wasm" }) as unknown as PdfWorker;
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> | null };

/** A worker's error as a typed refusal when it is one, else a plain error. */
export function toPdfError(e: unknown): Error {
  if (typeof e === "object" && e !== null && typeof (e as PdfRefusalShape).code === "string" && typeof (e as PdfRefusalShape).message === "string") return new PdfRefusal(e as PdfRefusalShape);
  return new Error(typeof e === "string" && e ? e : PDF_ENGINE_WORDS.failed);
}

export class PdfEngineClient {
  private worker: PdfWorker | null = null;
  private answered = false;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private closed = false;
  private failedStarts = 0;
  private pausedUntil = 0;
  respawns = 0;

  constructor(
    private readonly factory: PdfWorkerFactory = pdfModuleWorker,
    private readonly timeoutMs = PDF_CALL_TIMEOUT_MS,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private spawn(): PdfWorker {
    const w = this.factory();
    w.onmessage = (e) => this.onMessage(w, e.data);
    w.onerror = (e) => this.crash(w, true, new PdfEngineCrashedError(e?.message ? `${PDF_ENGINE_WORDS.stopped}: ${e.message}` : undefined));
    w.onmessageerror = () => this.crash(w, false, new PdfEngineCrashedError());
    this.worker = w;
    this.answered = false;
    return w;
  }

  /** Ends a worker that crashed and fails what waited on it; a worker that never answered counts as a failed start. */
  private crash(w: PdfWorker, startFailure: boolean, error: Error): void {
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
    if (started) this.failedStarts = 0;
    else if (startFailure && ++this.failedStarts >= PDF_MOST_FAILED_STARTS) this.pausedUntil = this.now() + PDF_RETRY_PAUSE_MS;
    this.failAll(!started && startFailure ? new Error(PDF_ENGINE_WORDS.unavailable) : error);
  }

  private armHead(w: PdfWorker): void {
    const head = this.pending.entries().next();
    if (head.done) return;
    const [id, p] = head.value;
    if (p.timer !== null) return;
    p.timer = setTimeout(() => {
      if (this.pending.has(id)) this.crash(w, false, new PdfEngineCrashedError(PDF_ENGINE_WORDS.noAnswer));
    }, this.timeoutMs);
  }

  call(method: PdfMethod, args: unknown[], transfer: Transferable[] = []): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error(PDF_ENGINE_WORDS.closed));
    if (!this.worker && this.failedStarts >= PDF_MOST_FAILED_STARTS) {
      if (this.now() < this.pausedUntil) return Promise.reject(new Error(PDF_ENGINE_WORDS.unavailable));
      this.failedStarts = PDF_MOST_FAILED_STARTS - 1;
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
  private bytesCall(method: PdfMethod, byteArgs: Uint8Array[], rest: unknown[] = []): Promise<unknown> {
    const copies = byteArgs.map((b) => b.slice());
    return this.call(method, [...copies, ...rest], copies.map((c) => c.buffer));
  }

  engineVersion(): Promise<string> {
    return this.call("engine_version", []) as Promise<string>;
  }
  inspect(bytes: Uint8Array): Promise<PdfInspection> {
    return this.bytesCall("inspect_pdf", [bytes]) as Promise<PdfInspection>;
  }
  /** `date` (ISO) stamps new and changed marks; left out, the engine's fixed date. */
  apply(bytes: Uint8Array, ops: readonly PdfOp[], date?: string): Promise<PdfApplied> {
    return this.bytesCall("apply_pdf_ops", [bytes], [JSON.stringify(date ? { ops, date } : { ops })]) as Promise<PdfApplied>;
  }
  diff(before: Uint8Array, after: Uint8Array): Promise<PdfDiff> {
    return this.bytesCall("diff_pdfs", [before, after]) as Promise<PdfDiff>;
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
    this.failAll(new Error(PDF_ENGINE_WORDS.closed));
  }

  private failAll(error: Error): void {
    for (const p of this.pending.values()) {
      if (p.timer !== null) clearTimeout(p.timer);
      p.reject(error);
    }
    this.pending.clear();
  }

  private onMessage(w: PdfWorker, msg: unknown): void {
    if (this.worker !== w || typeof msg !== "object" || msg === null) return;
    const m = msg as { id?: unknown; ok?: boolean; result?: unknown; error?: unknown; crashed?: boolean };
    if (typeof m.id !== "number") return;
    // A trap is the loaded engine stopping, even on the very first call: a crash (tried once more by the caller), never
    // a failed start (a module that never loaded).
    if (m.crashed) {
      this.answered = true;
      return void this.crash(w, false, new PdfEngineCrashedError(typeof m.error === "string" ? `${PDF_ENGINE_WORDS.stopped}: ${m.error}` : undefined));
    }
    this.answered = true;
    this.failedStarts = 0;
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    if (p.timer !== null) clearTimeout(p.timer);
    if (m.ok) p.resolve(m.result);
    else p.reject(toPdfError(m.error));
    this.armHead(w);
  }
}

let shared: PdfEngineClient | null = null;

/** The page's one PDF engine client, its worker started on the first call (Edit or Compare), never before. */
export function sharedPdfEngine(): PdfEngineClient {
  return (shared ??= new PdfEngineClient());
}
