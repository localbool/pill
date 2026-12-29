// What a thread's pane last read of the hub that is no row of the copy's (its deliverables, its renders, the member's
// own past messages), kept a while by thread: opened again it draws what it had at once, and reads it again after. One
// hub's alone: another hub, or a sign-out, forgets it all.

import { onHubSwitch } from "../shell/hubSwitch";

/** The most threads kept, the one used longest ago let go of first. */
export const THREADS_CACHED = 64;

export interface ThreadCache<T> {
  get(key: string): T | undefined;
  set(key: string, value: T): void;
  clear(): void;
  size(): number;
}

export function threadCache<T>(most = THREADS_CACHED): ThreadCache<T> {
  // Insertion order is recency: one read or written again moves to the end.
  const held = new Map<string, T>();
  const cache: ThreadCache<T> = {
    get(key) {
      const v = held.get(key);
      if (v === undefined) return undefined;
      held.delete(key);
      held.set(key, v);
      return v;
    },
    set(key, value) {
      held.delete(key);
      held.set(key, value);
      while (held.size > most) held.delete(held.keys().next().value as string);
    },
    clear: () => held.clear(),
    size: () => held.size,
  };
  onHubSwitch(cache.clear);
  return cache;
}
