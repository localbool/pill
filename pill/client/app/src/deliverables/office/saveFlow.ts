// How the built-in Office editors save: by themselves, `AUTOSAVE_MS` after the last edit (`schedule`), one save at a
// time; edits made while one uploads are saved by one follow-up save once it lands, never a second save racing the
// first with the same `expectHead`. A save by itself takes only what is staged (an open draft, a cell or a paragraph
// being typed, is never cut). A flush (Cmd/Ctrl+S, leaving the page, closing, "Send updates to thread") commits open
// drafts first (a cell, a paragraph, a shape's text being typed) and runs every edit asked so far before it saves.
// Closing with edits saves them first, settling again after each save, and asks to drop them only when a save fails
// or edits are still coming after GUARD_MOST_SAVES saves.
//
// A save that fails (not a conflict) stops saving by itself (`mayAutoSave` says no) until the next edit, Retry or
// Cmd/Ctrl+S: no storm of retries every beat.
//
// Framework-free, so it is tested with no page: `OfficeView.tsx` gives it the session and how one save is stored.

import { AUTOSAVE_MS } from "../adapterContract";
import type { OfficeEditSession } from "./editSession";

/** `quiet`, where a session has it, also waits for changes asked while it waited (`OfficeEditSession.quiet`). */
export type FlowSession = Pick<OfficeEditSession, "dirty" | "idle" | "discard"> & { quiet?(): Promise<void> };

/** Saves the close guard runs at most before asking to drop what is still being changed: it never loops for ever. */
export const GUARD_MOST_SAVES = 8;

/**
 * What one save did: `true` nothing is left unsaved; `"more"` it landed and edits made meanwhile wait for the next;
 * `false` it failed or was refused (a conflict), and nothing more is saved by itself.
 */
export type SaveOutcome = boolean | "more";

export interface SaveFlowHost<S extends FlowSession> {
  /** The open session, or none yet. */
  session(): S | null;
  /** Stores what is staged now. */
  saveNow(s: S): Promise<SaveOutcome>;
  /** Asks whether to drop the edits a failed save left (on close). */
  confirmDrop(): Promise<boolean>;
  /** A save may run by itself now: editing is on, no conflict stands and the last save did not fail. Default yes. */
  mayAutoSave?(): boolean;
  /** How long after the last edit a save runs by itself; default `AUTOSAVE_MS`. */
  autosaveMs?: number;
}

/** How many saves in a row a flush runs to save edits made while the one before it uploaded. */
const FLUSH_MOST_SAVES = 5;

export class OfficeSaveFlow<S extends FlowSession = OfficeEditSession> {
  private readonly flushers = new Set<() => Promise<unknown> | unknown>();
  /** The save running now, so a second save, a flush or the close guard waits for it rather than racing it. */
  private running: Promise<SaveOutcome> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** An edit came while a save ran: one follow-up save once it lands. */
  private again = false;
  private stopped = false;

  constructor(private readonly host: SaveFlowHost<S>) {}

  /** An editor's open draft, committed before a flush or close. Returns the remover. */
  onFlush(fn: () => Promise<unknown> | unknown): () => void {
    this.flushers.add(fn);
    return () => {
      this.flushers.delete(fn);
    };
  }

  /** A save is running. */
  get saving(): boolean {
    return this.running !== null;
  }

  /** A save by itself is waiting for edits to settle. */
  get scheduled(): boolean {
    return this.timer !== undefined;
  }

  /**
   * Every open draft staged, then every change asked so far run, and any asked meanwhile (an insert resuming from its
   * own wait): what `dirty` says after this is the whole truth.
   */
  async settle(s: S): Promise<void> {
    for (const fn of [...this.flushers]) {
      try {
        await fn();
      } catch {
        // A draft that cannot be staged says why itself; the rest still settle.
      }
    }
    await (s.quiet ? s.quiet() : s.idle());
  }

  private mayAuto(): boolean {
    return !this.stopped && (this.host.mayAutoSave?.() ?? true);
  }

  /**
   * Said after each change of the session: a save by itself `AUTOSAVE_MS` after the last one (each change starts the
   * wait again); while a save runs, one follow-up once it lands.
   */
  schedule(): void {
    this.cancel();
    if (!this.mayAuto()) return;
    const s = this.host.session();
    if (!s?.dirty) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.save({ drafts: false }).catch(() => false);
    }, this.host.autosaveMs ?? AUTOSAVE_MS);
  }

  /** The save waiting to run by itself, dropped. */
  cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /**
   * One save: with `drafts` (a flush, Cmd/Ctrl+S) open drafts are committed first; by itself (`drafts: false`) only
   * what is staged is saved. A save already running is the one returned. Once it lands, edits made meanwhile are saved
   * by one follow-up save (by itself only while it may).
   */
  save(o: { drafts?: boolean } = {}): Promise<SaveOutcome> {
    if (this.running) return this.running;
    this.cancel();
    const run = (async (): Promise<SaveOutcome> => {
      const s = this.host.session();
      if (!s) return true;
      if (o.drafts !== false) await this.settle(s);
      else await s.idle();
      if (!s.dirty) return true;
      return this.host.saveNow(s);
    })().finally(() => {
      if (this.running !== run) return;
      this.running = null;
      const again = this.again;
      this.again = false;
      // Edits that came while it uploaded: saved by one follow-up save at once (it landed, so nothing races it).
      void run.then((out) => {
        if (this.stopped || out === false || this.running) return;
        if (out === "more" || again) {
          if (!this.mayAuto()) return;
          this.cancel();
          this.timer = setTimeout(() => {
            this.timer = undefined;
            void this.save({ drafts: false }).catch(() => false);
          }, 0);
        }
      });
    });
    this.running = run;
    return run;
  }

  /** Saves until nothing is left unsaved (edits typed while one uploads go in the next), a conflict or a failure. */
  async flush(): Promise<boolean> {
    this.cancel();
    if (this.running) await this.running.catch(() => false);
    for (let i = 0; i < FLUSH_MOST_SAVES; i++) {
      const out = await this.save({ drafts: true }).catch(() => false as const);
      if (out === true) return true;
      if (out === false) return false;
    }
    return !this.host.session()?.dirty;
  }

  /**
   * Before the surface closes: true to let it close. Edits are saved first, and settled again after each save until
   * nothing is left: an insert resuming once the close's own save has run (a picture or block waiting on the session)
   * is saved too, never journaled into a closed surface. A failed save, or edits still coming after
   * `GUARD_MOST_SAVES` saves, asks to drop them.
   */
  async guard(): Promise<boolean> {
    const s = this.host.session();
    if (!s) return true;
    // A save already running is waited for; then open drafts and edits still being applied are counted.
    if (this.running) await this.running.catch(() => false);
    this.cancel();
    for (let saves = 0; ; saves++) {
      await this.settle(s);
      if (!s.dirty) return true;
      if (saves === GUARD_MOST_SAVES) break;
      // A save that lands (all of it, or with edits made meanwhile left for the next) settles again; one that fails or
      // is refused asks to drop.
      if ((await this.save({ drafts: true }).catch(() => false as const)) === false) break;
    }
    if (!(await this.host.confirmDrop())) return false;
    await s.discard();
    return true;
  }

  /** Nothing more is saved by itself (the view is gone). */
  stop(): void {
    this.stopped = true;
    this.cancel();
  }
}
