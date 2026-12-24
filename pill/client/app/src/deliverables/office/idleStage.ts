// Instant auto-save for a box still open (Step 4, #43660 Design Read A): what an Office editor's open edit box holds (a
// Docs paragraph or table cell, a slide's text box or speaker notes, a sheet's cell) is staged `AUTOSAVE_MS` after the
// last key, the box left open with its caret where it was, so the save that follows stores the words without the
// person ever leaving the box. Never while an input method composes a word (it goes once the word is confirmed),
// never while an edit is still being applied (it waits its turn).
//
// Each editor keeps the open box's own block, shape or cell drawn as it is while the box is open (Step 4b P1-B), so a
// stage never takes the focused box down: its caret, its focus and an input method's word stay, and a blur meanwhile
// is the person's own.

import { onCleanup } from "solid-js";
import { AUTOSAVE_MS } from "../adapterContract";

export interface IdleStage {
  /** A key went into the box: the stage waits for the next pause. */
  poke: () => void;
  /** The box was committed or closed: nothing is staged for it any more. */
  cancel: () => void;
  /** An input method started or finished composing a word in the box. */
  composing: (on: boolean) => void;
  /** Stages what the box holds now (the page hidden: Step 4b P2-B), the box left open; resolves once applied. */
  now: () => Promise<unknown>;
}

export function idleStage(o: {
  /** Stages what the open box holds against what the view has; resolves once applied. Nothing to stage: nothing. */
  stage: () => Promise<unknown> | null;
  /** An edit is still being applied: try again after the next pause. */
  busy: () => boolean;
  ms?: number;
}): IdleStage {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let composing = false;
  let disposed = false;
  /** One stage at a time from the box: a pause while one applies waits for it. */
  let running: Promise<unknown> | null = null;
  const go = (): Promise<unknown> => {
    const p = o.stage();
    if (!p) return Promise.resolve();
    // A stage refused or thrown is the editor's to say (its notice); never an unhandled rejection here.
    const run = p
      .catch(() => undefined)
      .finally(() => {
        if (running === run) running = null;
      });
    running = run;
    return run;
  };
  const run = () => {
    timer = undefined;
    if (disposed) return;
    if (composing || running || o.busy()) return poke();
    void go();
  };
  function poke() {
    clearTimeout(timer);
    timer = setTimeout(run, o.ms ?? AUTOSAVE_MS);
  }
  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  onCleanup(() => {
    disposed = true;
    cancel();
  });
  return {
    poke,
    cancel,
    composing: (on) => {
      composing = on;
      if (!on && timer === undefined) poke();
    },
    now: () => {
      cancel();
      if (disposed || composing) return Promise.resolve();
      return (running ?? Promise.resolve()).then(() => (disposed ? undefined : go()));
    },
  };
}

export interface CommitChain {
  /** A box's commit is still being staged (its box already closed): the editor's draft flag stays up meanwhile. */
  active: () => boolean;
  /**
   * Runs `run` once everything chained before it (`prev`: the box's own pause-save, an earlier commit) has landed, so it
   * reads the view as that left it and the words are written once (Step 4b P1-A). Counted from now until `run` and the
   * stage it returns have settled, then `sync` tells the view again (`#48240` m-a).
   */
  after: <T>(prev: Promise<unknown>, run: () => T | Promise<T>) => Promise<T>;
}

/**
 * The commits a box makes as it closes (Enter, a blur, Escape, a flush), each chained behind what was still being
 * applied. The box closes at once, but its words are not staged until its commit lands: until then the editor still
 * tells the view it holds a draft, so leaving the page asks and a flush still waits (`#48240` m-a).
 */
export function commitChain(sync: () => void): CommitChain {
  let inFlight = 0;
  return {
    active: () => inFlight > 0,
    after: <T>(prev: Promise<unknown>, run: () => T | Promise<T>): Promise<T> => {
      inFlight++;
      return prev
        .catch(() => undefined)
        .then(run)
        .finally(() => {
          inFlight--;
          sync();
        });
    },
  };
}
