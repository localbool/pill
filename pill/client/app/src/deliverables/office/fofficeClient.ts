// The page's handle on `foffice.worker.ts` (F-Office painting a `.docx` page by page), loaded by `PaginatedDocView`
// with a dynamic `import()` only when Pages opens: nothing of it, its worker or its WebAssembly is in the app's first
// chunks, and no Edit or Text view, workbook or deck ever fetches it.
//
// Turns: every `open` is a new turn, and whatever an older turn still waits for (its open, its pages) comes back null,
// never drawn over the newer document. Disposal is hard: `dispose()` asks the worker to free what it holds, then ends
// it at once (`terminate()`), whatever it answered, so its WebAssembly memory is given back whole; and a worker that
// has opened `recycleAfter` documents is ended and a fresh one started for the next. A worker that stops (an error
// event, an unreadable message, a trap it reports, no answer in time) is ended and every call waiting on it rejected
// with a `FofficeError` of kind `crashed`; the next call starts a fresh one. The edit session never shares this
// worker, so nothing staged is touched by any of it.

import { STALE_DOC, type FofficeOpened, type FofficeRendered } from "./fofficeProtocol";
import "../../i18n/catalogs/en/deliverables";
import { t } from "../../i18n/t";

export type FofficeErrorKind = "crashed" | "failed" | "closed";

export class FofficeError extends Error {
  readonly kind: FofficeErrorKind;
  constructor(kind: FofficeErrorKind, message: string) {
    super(message);
    this.name = "FofficeError";
    this.kind = kind;
  }
}

/** What the client needs of a `Worker`. */
export interface FofficeWorker {
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
  onmessageerror: ((event: unknown) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
}

export type FofficeWorkerFactory = () => FofficeWorker;

/** The default factory: the module worker, a chunk of its own. */
export function fofficeModuleWorker(): FofficeWorker {
  return new Worker(new URL("./foffice.worker.ts", import.meta.url), { type: "module", name: "pill-office-pages" }) as unknown as FofficeWorker;
}

/** Documents one worker opens before it is ended and a fresh one takes over. */
export const FOFFICE_RECYCLE_AFTER = 4;
/** How long one call may take before the worker is taken for stuck and ended. */
export const FOFFICE_CALL_TIMEOUT_MS = 60_000;

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> | null };

export interface FofficeStats {
  started: number;
  ended: number;
  live: boolean;
  opens: number;
}

export class FofficeClient {
  private worker: FofficeWorker | null = null;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private turn = 0;
  /** The open document of the current turn, by the worker's number. */
  private doc: number | null = null;
  /** Documents the current worker opened. */
  private opened = 0;
  private disposed = false;
  readonly stats: FofficeStats = { started: 0, ended: 0, live: false, opens: 0 };

  constructor(
    private readonly factory: FofficeWorkerFactory = fofficeModuleWorker,
    private readonly recycleAfter = FOFFICE_RECYCLE_AFTER,
    private readonly timeoutMs = FOFFICE_CALL_TIMEOUT_MS,
  ) {}

  get closed(): boolean {
    return this.disposed;
  }

  /**
   * Lays `bytes` out as the newest turn. Null when a newer open (or `dispose`) came meanwhile. The bytes are copied
   * before they cross, so the caller's stay usable.
   */
  async open(bytes: Uint8Array, mobile = false): Promise<FofficeOpened | null> {
    if (this.disposed) throw new FofficeError("closed", "Pages was closed");
    const t = ++this.turn;
    this.doc = null;
    if (this.worker && this.opened >= this.recycleAfter) this.end(this.worker, null);
    if (!this.worker) this.spawn();
    this.opened += 1;
    this.stats.opens += 1;
    const copy = bytes.slice();
    try {
      const res = (await this.call({ op: "open", bytes: copy.buffer, mobile }, [copy.buffer])) as FofficeOpened;
      if (t !== this.turn) return null;
      this.doc = res.doc;
      return res;
    } catch (e) {
      if (t !== this.turn) return null;
      throw e;
    }
  }

  /** Paints a page of the current turn's document. Null when the turn moved on (a newer open, `dispose`). */
  async renderPage(page: number, dpi: number): Promise<FofficeRendered | null> {
    const t = this.turn;
    const doc = this.doc;
    if (this.disposed || doc === null) return null;
    try {
      const res = (await this.call({ op: "render", doc, page, dpi })) as FofficeRendered;
      return t === this.turn ? res : null;
    } catch (e) {
      if (t !== this.turn || (e instanceof FofficeError && e.kind === "failed" && e.message === STALE_DOC)) return null;
      throw e;
    }
  }

  /** Frees the open document (the worker and its fonts stay, for the next). */
  async close(): Promise<void> {
    this.turn += 1;
    this.doc = null;
    if (!this.worker || this.disposed) return;
    await this.call({ op: "close" }).catch(() => undefined);
  }

  /**
   * Ends it all: asks the worker to free its document, renderer and fonts, then terminates it straight away, whatever
   * it answered. Everything waiting is rejected as closed. Safe to call twice.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.turn += 1;
    this.doc = null;
    const w = this.worker;
    if (w) {
      try {
        w.postMessage({ id: ++this.seq, op: "dispose" });
      } catch {
        // Already gone.
      }
      this.end(w, new FofficeError("closed", "Pages was closed"));
    }
    this.failAll(new FofficeError("closed", "Pages was closed"));
  }

  private spawn(): FofficeWorker {
    const w = this.factory();
    w.onmessage = (e) => this.onMessage(w, e.data);
    w.onerror = (e) => this.end(w, new FofficeError("crashed", e?.message ? `The Pages engine stopped: ${e.message}` : "The Pages engine stopped"));
    w.onmessageerror = () => this.end(w, new FofficeError("crashed", "The Pages engine stopped"));
    this.worker = w;
    this.opened = 0;
    this.stats.started += 1;
    this.stats.live = true;
    return w;
  }

  /** Ends a worker (stale ones are ignored) and fails what waited on it: with `error`, or as stale (null) on a recycle. */
  private end(w: FofficeWorker, error: FofficeError | null): void {
    if (this.worker !== w) return;
    this.worker = null;
    this.doc = null;
    w.onmessage = null;
    w.onerror = null;
    w.onmessageerror = null;
    try {
      w.terminate();
    } catch {
      // Already gone.
    }
    this.stats.ended += 1;
    this.stats.live = false;
    this.failAll(error ?? new FofficeError("failed", STALE_DOC));
  }

  private call(msg: Record<string, unknown>, transfer: Transferable[] = []): Promise<unknown> {
    if (this.disposed) return Promise.reject(new FofficeError("closed", "Pages was closed"));
    const w = this.worker ?? this.spawn();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, timer: null });
      this.armHead(w);
      w.postMessage({ id, ...msg }, transfer);
    });
  }

  /** The worker answers in order: only the first waiting call's clock runs. */
  private armHead(w: FofficeWorker): void {
    const head = this.pending.entries().next();
    if (head.done) return;
    const [id, p] = head.value;
    if (p.timer !== null) return;
    p.timer = setTimeout(() => {
      if (this.pending.has(id)) this.end(w, new FofficeError("crashed", t("deliverables.engine.pagesNoAnswer")));
    }, this.timeoutMs);
  }

  private failAll(error: Error): void {
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const p of waiting) {
      if (p.timer !== null) clearTimeout(p.timer);
      p.reject(error);
    }
  }

  private onMessage(w: FofficeWorker, data: unknown): void {
    if (this.worker !== w || typeof data !== "object" || data === null) return;
    const m = data as { id?: unknown; ok?: boolean; result?: unknown; error?: unknown; crashed?: boolean };
    if (typeof m.id !== "number") return;
    if (m.crashed) {
      this.end(w, new FofficeError("crashed", typeof m.error === "string" ? `The Pages engine stopped: ${m.error}` : "The Pages engine stopped"));
      return;
    }
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    if (p.timer !== null) clearTimeout(p.timer);
    if (m.ok) p.resolve(m.result);
    else p.reject(new FofficeError("failed", typeof m.error === "string" && m.error ? m.error : "The Pages engine failed"));
    this.armHead(w);
  }
}
