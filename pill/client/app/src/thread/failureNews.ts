// Which failed turns a thread pane tells at once (said urgently by the app's announcer as AgentTurn draws its notice,
// marked `data-told`; the notice holds no live region): those whose end came while the reader had the thread open,
// after it first came live, however the turn began (seen running, opened partway through, or refused before it began:
// its start and end in one push). Never the history: the window the thread opened with, older pages read in later,
// another version picked. A failure is known by the seq of the piece that ended it, which no slide of the window
// changes (a turn's key does, once its start slides out), and is told once: the virtual list drawing its notice again,
// scrolled back to or keyed anew, stays quiet.

/** The window as the pane reads it: whether new pieces come live, and the newest it holds. */
interface Held {
  live: boolean;
  last: number;
  failed?: string;
  pieces: ReadonlyArray<{ seq: number }>;
}

export interface FailureNews {
  /** The pane's thread and window as they are now. Cheap to call again with the same. */
  see(thread: string | null | undefined, window: Held | undefined): void;
  /**
   * Whether a failed turn's notice is told at once, by the seq of the piece that ended it (`ended`): true once, for an
   * end that came after the thread first came live, then never again for this thread.
   */
  tell(ended: number | null): boolean;
}

export function failureNews(): FailureNews {
  let thread: string | null = null;
  // The newest piece the window held when it first came live for this thread: every end up to it is history.
  let upTo: number | null = null;
  const told = new Set<number>();
  return {
    see(id, window) {
      const t = id || null;
      if (t !== thread) {
        thread = t;
        upTo = null;
        told.clear();
      }
      if (upTo !== null) return;
      // Until the hub sends what comes as it comes, the window is the device's copy or the hub's catching up:
      // history either way.
      if (!window || !window.live || window.failed) return;
      let newest = window.last;
      for (const p of window.pieces) if (p.seq > newest) newest = p.seq;
      upTo = newest;
    },
    tell(ended) {
      if (ended === null || upTo === null || told.has(ended) || ended <= upTo) return false;
      told.add(ended);
      return true;
    },
  };
}
