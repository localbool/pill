// Pre-warming a Discussion before it is opened (Hive Mind v2 legibility): the thread the pointer rests on, or the
// keyboard reaches, is put on the worker's screen a moment early, so opening it draws what is already here.
//
//   warm(thread)                  at once (focus, a press): updates the recent list, cancels a pending intent.
//   warmIntent(thread, 65)        a pointer resting on it: warms after 65ms unless `cancelWarmIntent` comes first,
//                                 so a fast sweep across twenty Discussions opens none of them.
//   cancelWarmIntent(thread)      the pointer left before it rested.
//
// At most `WARM_CAP` threads are held warm, the oldest let go first; each is let go `WARM_TTL_MS` after it was last
// warmed. Pure but for the watch it is handed and the clock: `createWarmer` takes both, so tests drive it.

export const WARM_CAP = 16;
export const WARM_TTL_MS = 60_000;
export const WARM_INTENT_MS = 65;

type Timer = ReturnType<typeof setTimeout>;
export interface WarmDeps {
  /** Starts watching a thread's window; the stop lets it go. Null when there is nothing to watch with yet. */
  watch: (thread: string) => { stop: () => void } | null;
  setTimeout?: (fn: () => void, ms: number) => Timer;
  clearTimeout?: (t: Timer) => void;
}

export interface Warmer {
  warm(thread: string): void;
  warmIntent(thread: string, delayMs?: number): void;
  cancelWarmIntent(thread: string): void;
  /** The threads held warm, oldest first. */
  held(): string[];
  /** Threads with a pending intent. */
  pending(): string[];
  /** Lets every thread go. */
  clear(): void;
}

export function createWarmer(deps: WarmDeps): Warmer {
  const set = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const unset = deps.clearTimeout ?? ((t) => clearTimeout(t));
  // Insertion order is recency: a thread warmed again is moved to the end.
  const early = new Map<string, { stop: () => void; timer: Timer }>();
  const intents = new Map<string, Timer>();
  const cool = (thread: string) => {
    const e = early.get(thread);
    if (!e) return;
    unset(e.timer);
    e.stop();
    early.delete(thread);
  };
  const warm = (thread: string) => {
    if (!thread) return;
    const pending = intents.get(thread);
    if (pending !== undefined) {
      unset(pending);
      intents.delete(thread);
    }
    const had = early.get(thread);
    if (had) {
      unset(had.timer);
      early.delete(thread);
      had.timer = set(() => cool(thread), WARM_TTL_MS);
      early.set(thread, had);
      return;
    }
    const w = deps.watch(thread);
    if (!w) return;
    early.set(thread, { stop: () => w.stop(), timer: set(() => cool(thread), WARM_TTL_MS) });
    while (early.size > WARM_CAP) cool(early.keys().next().value as string);
  };
  return {
    warm,
    warmIntent(thread, delayMs = WARM_INTENT_MS) {
      if (!thread || intents.has(thread)) return;
      // Already warm: the rest only renews it, which a press does too; nothing to wait for.
      if (early.has(thread)) return warm(thread);
      intents.set(
        thread,
        set(() => {
          intents.delete(thread);
          warm(thread);
        }, delayMs),
      );
    },
    cancelWarmIntent(thread) {
      const t = intents.get(thread);
      if (t === undefined) return;
      unset(t);
      intents.delete(thread);
    },
    held: () => [...early.keys()],
    pending: () => [...intents.keys()],
    clear() {
      for (const t of intents.values()) unset(t);
      intents.clear();
      for (const k of [...early.keys()]) cool(k);
    },
  };
}
