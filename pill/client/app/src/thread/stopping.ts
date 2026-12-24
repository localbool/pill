// Stop answers the press at once. `thread.interrupt` goes hub, node, harness and back before the turn ends; until then
// the thread is marked as stopping for the turn Stop was pressed on, so every Stop of it (the composer's and the live
// line's) rests and says so, and a second press asks nothing again. The mark is gone once that turn ends or another
// starts, when the hub refuses, and after `RETRY_MS` with the turn still running, so Stop can be pressed again.
//
// A turn run ahead of the queue (`ranAhead.ts`) is not the record's: the hub drops the thread from the queue at once
// (warm, no turn) and may queue a follow-up under a new turn id, while the node's end of the stopped turn comes later.
// Its mark is held by the seq of that turn's start mark instead (`ahead`), until the transcript ends it, another turn
// starts there, or the record runs a turn.

import { createSignal } from "solid-js";

/** How long a stop is drawn as on its way while the turn keeps running: then Stop can be pressed again. */
export const RETRY_MS = 15_000;

interface Mark {
  turn: string | null;
  /** Stop pressed on a turn run ahead of the queue: the seq of its start mark (`openTurnStart`), else `null`. */
  ahead: number | null;
  n: number;
  timer?: ReturnType<typeof setTimeout>;
}

/** What `send` hands back: its answer, `ok` when the hub took the command. */
export type SendFn = (name: string, args: Record<string, unknown>) => { answer?: PromiseLike<unknown> } | void;

// The marks themselves, read and written at once (a signal's write lands at its next flush); `version` wakes what
// draws them.
const marks = new Map<string, Mark>();
const [version, setVersion] = createSignal(0, { ownedWrite: true });
let n = 0;

function unmark(thread: string, only?: number): void {
  const m = marks.get(thread);
  if (!m || (only !== undefined && m.n !== only)) return;
  clearTimeout(m.timer);
  marks.delete(thread);
  setVersion((v) => v + 1);
}

/**
 * Stops the thread's running turn: marked as stopping for `turn` at once, then `thread.interrupt` sent. `ahead`: the
 * turn is one run ahead of the queue, by the seq of its start mark. Nothing is sent while a stop of that turn is
 * already on its way. Answers whether it was sent.
 */
export function requestStop(thread: string, turn: string | null, sendFn: SendFn, retryMs = RETRY_MS, ahead: number | null = null): boolean {
  const was = marks.get(thread);
  if (was && (was.turn === turn || (ahead !== null && was.ahead === ahead))) return false;
  if (was) clearTimeout(was.timer);
  const mark: Mark = { turn, ahead, n: ++n };
  marks.set(thread, mark);
  setVersion((v) => v + 1);
  mark.timer = setTimeout(() => unmark(thread, mark.n), retryMs);
  // Never what keeps a test's process up.
  (mark.timer as { unref?: () => void }).unref?.();
  try {
    const answer = sendFn("thread.interrupt", { thread })?.answer;
    answer?.then(
      (a) => {
        if (!(a && (a as { ok?: unknown }).ok)) unmark(thread, mark.n);
      },
      () => unmark(thread, mark.n),
    );
  } catch {
    unmark(thread, mark.n);
    return false;
  }
  return true;
}

/**
 * Whether the mark still holds. While the record runs a turn, only a stop of that turn does (one run ahead and then
 * admitted is the same turn; another admitted turn is not). Else only a stop of a turn run ahead whose start mark is
 * still the open one (`openSeq`): the thread may be warm or queued again meanwhile.
 */
function matches(m: Mark, running: boolean, turn: string | null, openSeq?: number | null): boolean {
  if (running) return m.turn === turn;
  return m.ahead !== null && openSeq !== undefined && openSeq !== null && m.ahead === openSeq;
}

/**
 * Whether the thread's turn is stopping: it runs as `turn` and Stop was pressed on that turn, or the turn run ahead
 * whose start mark is `openSeq` is still open and Stop was pressed on it.
 */
export function isStopping(thread: string, running: boolean, turn: string | null, openSeq?: number | null): boolean {
  version();
  const m = marks.get(thread);
  return !!m && matches(m, running, turn, openSeq);
}

/**
 * Drops the thread's mark once it no longer applies: its turn ended, or another turn runs or starts. `openSeq`
 * `undefined`: the transcript is not read yet, which ends no turn run ahead.
 */
export function settleStop(thread: string, running: boolean, turn: string | null, openSeq?: number | null): void {
  const m = marks.get(thread);
  if (!m) return;
  if (!running && m.ahead !== null && openSeq === undefined) return;
  if (!matches(m, running, turn, openSeq)) unmark(thread, m.n);
}
