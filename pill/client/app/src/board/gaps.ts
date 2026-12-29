// The board's gaps: more changed than frames carried, so the screen reads
// again. One read at a time, what comes meanwhile joined into the next. The
// watch has moved on past a gap by the time it is heard, so the hub never says
// it again: one whose read failed is kept, and read again, until a read lands
// or everything is read afresh (`clear`). Pure, with the clock passed in for
// tests.

import { timers } from "./soon";
import type { Clock } from "./soon";

/** Messages `from`..`to` to read; `from` past `to`: the newest page, in place of all that is held. */
export interface Gap {
  from: number;
  to: number;
  rev: number;
}

/** A failed read is made again after this long, twice as long each time it fails again, up to the most. */
export const AGAIN_FIRST = 1_000;
export const AGAIN_MOST = 30_000;

/** Two gaps as one: the widest range, and `from` past `to` (read the newest page) when either was. */
export function joinGap(a: Gap | null, b: Gap): Gap {
  if (!a) return { from: b.from, to: b.to, rev: b.rev };
  const to = Math.max(a.to, b.to);
  const afresh = a.from > a.to || b.from > b.to;
  return { from: afresh ? to + 1 : Math.min(a.from, b.from), to, rev: Math.max(a.rev, b.rev) };
}

export interface Gaps {
  /** Reads `gap`, with any still owed: now, or once the read under way ends. */
  add(gap: Gap): void;
  /** Nothing is owed any more: all of it is read afresh, or the screen is gone. A read under way is not made again. */
  clear(): void;
}

/** `read` settles once the gap is drawn (or needs no drawing), and rejects where it could not be read. */
export function gaps(read: (gap: Gap) => Promise<void>, clock: Clock = timers): Gaps {
  let owed: Gap | null = null;
  let busy = false;
  let fails = 0;
  let timer: unknown = undefined;
  let era = 0;
  const disarm = () => {
    if (timer !== undefined) clock.clear(timer);
    timer = undefined;
  };
  const next = async (): Promise<void> => {
    disarm();
    if (busy || !owed) return;
    const gap = owed;
    const my = era;
    owed = null;
    busy = true;
    let failed = false;
    try {
      await read(gap);
      if (my === era) fails = 0;
    } catch {
      if (my === era) {
        failed = true;
        owed = joinGap(owed, gap);
      }
    }
    busy = false;
    if (failed) timer = clock.set(() => void next(), Math.min(AGAIN_MOST, AGAIN_FIRST * 2 ** fails++));
    else void next();
  };
  return {
    add(gap) {
      owed = joinGap(owed, gap);
      void next();
    },
    clear() {
      era++;
      owed = null;
      fails = 0;
      disarm();
    },
  };
}
