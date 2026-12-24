// The main thread's handle on `ironcalc.worker.ts` (IronCalc, used to calculate formula results only). Started on the
// first recalculation (a workbook with formulas), bounded: once the worker has started IronCalc (its module fetched
// and compiled, within `CALC_START_TIMEOUT_MS`), a recalculation that takes longer than `RECALC_TIMEOUT_MS` (or
// traps, or errs) ends the worker, and the next one starts a fresh worker that reads the workbook again. `dispose`
// asks the worker to free its model and ends it (`terminate()`, which frees everything it held whatever it was doing),
// on unmount, a switch of revision, or once a read-only view is drawn.

import { RECALC_TIMEOUT_MS, type RecalcClient, type RecalcRequest, type RecalcResult } from "./ironcalcBridge";

/** What the client needs of a `Worker`. */
export interface CalcWorker {
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
}

export type CalcWorkerFactory = () => CalcWorker;

/** The default factory: the module worker, a chunk of its own (with IronCalc's `.wasm`) fetched on first use. */
export function ironcalcModuleWorker(): CalcWorker {
  return new Worker(new URL("./ironcalc.worker.ts", import.meta.url), { type: "module", name: "pill-ironcalc" }) as unknown as CalcWorker;
}

type Pending = { resolve: (r: RecalcResult) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };

/** How long the worker may take to start IronCalc (fetch and compile its module) before the calculation's own bound. */
export const CALC_START_TIMEOUT_MS = 30_000;

export class IronCalcClient implements RecalcClient {
  private worker: CalcWorker | null = null;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private closed = false;
  /** Workers started (the first one included). */
  spawned = 0;
  /** Workers ended (a timeout, a crash, `dispose`). */
  ended = 0;

  constructor(
    private readonly factory: CalcWorkerFactory = ironcalcModuleWorker,
    private readonly timeoutMs = RECALC_TIMEOUT_MS,
    private readonly startMs = CALC_START_TIMEOUT_MS,
  ) {}

  /** A worker is running. */
  get live(): boolean {
    return this.worker !== null;
  }

  private spawn(): CalcWorker {
    const w = this.factory();
    this.spawned++;
    w.onmessage = (e) => this.onMessage(w, e.data);
    w.onerror = (e) => this.end(w, new Error(e?.message || "The calculation stopped"));
    this.worker = w;
    return w;
  }

  /** Ends a worker and fails what waited on it; the next call starts a fresh one. */
  private end(w: CalcWorker, error: Error): void {
    if (this.worker !== w) return;
    this.worker = null;
    w.onmessage = null;
    w.onerror = null;
    try {
      w.terminate();
    } catch {
      // Already gone.
    }
    this.ended++;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(error);
    }
    this.pending.clear();
  }

  recalc(req: RecalcRequest): Promise<RecalcResult> {
    if (this.closed) return Promise.reject(new Error("The calculation was closed"));
    const w = this.worker ?? this.spawn();
    const id = ++this.seq;
    // Copies cross: the caller's bytes (the session's views) stay usable.
    const bytes = req.bytes.slice();
    const prevBytes = req.prevBytes ? req.prevBytes.slice() : null;
    return new Promise<RecalcResult>((resolve, reject) => {
      // The calculation's own bound starts once IronCalc has started (`started`), not while its module loads.
      const timer = setTimeout(() => this.end(w, new Error("The calculation did not start")), this.startMs);
      this.pending.set(id, { resolve, reject, timer });
      w.postMessage({ id, type: "recalc", req: { ...req, bytes, prevBytes } }, prevBytes ? [bytes.buffer, prevBytes.buffer] : [bytes.buffer]);
    });
  }

  /** Starts the worker and has it start IronCalc (fetch and compile its module); nothing is answered or awaited. */
  warm(): void {
    if (this.closed) return;
    (this.worker ?? this.spawn()).postMessage({ id: ++this.seq, type: "warm" });
  }

  commit(written: boolean, key: string | null, dropped: readonly string[] = []): void {
    this.worker?.postMessage({ id: ++this.seq, type: "commit", written, key, dropped: [...dropped] });
  }

  dispose(): void {
    this.closed = true;
    const w = this.worker;
    if (!w) return;
    // The model is freed in the worker, then the worker is ended (which frees its memory whatever it was doing).
    try {
      w.postMessage({ id: ++this.seq, type: "dispose" });
    } catch {
      // Already gone.
    }
    this.end(w, new Error("The calculation was closed"));
  }

  private onMessage(w: CalcWorker, msg: unknown): void {
    if (this.worker !== w || typeof msg !== "object" || msg === null) return;
    const m = msg as { id?: unknown; ok?: boolean; started?: boolean; result?: RecalcResult; error?: unknown; crashed?: boolean };
    if (m.crashed) {
      this.end(w, new Error(typeof m.error === "string" ? m.error : "The calculation stopped"));
      return;
    }
    if (typeof m.id !== "number") return;
    const p = this.pending.get(m.id);
    if (!p) return;
    if (m.started) {
      clearTimeout(p.timer);
      p.timer = setTimeout(() => this.end(w, new Error("The calculation took too long")), this.timeoutMs);
      return;
    }
    this.pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.ok && m.result) p.resolve(m.result);
    else p.reject(new Error(typeof m.error === "string" && m.error ? m.error : "The calculation failed"));
  }
}
