// What was let go of and may be wanted again in a moment (a thread switched away from and back to): held a while, a few
// at most, then really let go. Used on the page (`client.ts`) and in the worker (`engine.ts`).

/** How long what was let go of is held, and how many at once. Either at 0: nothing is held, it goes at once. */
export interface GraceBounds {
  ms: number;
  most: number;
}

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/**
 * Keys held for `ms` after they were let go of, `most` at once: the one held longest goes first. `gone` is told of each
 * as it goes, once, unless it was taken back (`take`) or forgotten (`clear`). One timer for all of them, however many:
 * each is held as long as the others, so they go in the order they came.
 */
export class Grace {
  private readonly due = new Map<string, number>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly bounds: GraceBounds,
    private readonly gone: (key: string) => void,
  ) {}

  get size(): number {
    return this.due.size;
  }

  has(key: string): boolean {
    return this.due.has(key);
  }

  /** Holds `key` from now. */
  hold(key: string): void {
    const { ms, most } = this.bounds;
    this.due.delete(key);
    if (!(ms > 0 && most > 0)) {
      this.gone(key);
      return;
    }
    this.due.set(key, now() + ms);
    this.trim(most);
    this.arm();
  }

  /** Wanted again: held no longer, and not gone. Whether it was held. */
  take(key: string): boolean {
    const held = this.due.delete(key);
    if (held) this.arm();
    return held;
  }

  /** All but the `most` held last go now. */
  trim(most: number): void {
    for (const key of this.due.keys()) {
      if (this.due.size <= most) break;
      this.due.delete(key);
      this.gone(key);
    }
    this.arm();
  }

  /** Every one goes now. */
  flush(): void {
    this.trim(0);
  }

  /** Every one is forgotten, `gone` told of none: what they were, for the caller to put away itself. */
  clear(): string[] {
    const keys = [...this.due.keys()];
    this.due.clear();
    this.arm();
    return keys;
  }

  /** A timer runs while anything is held, and only then. One that comes early (the first was taken) waits again. */
  private arm(): void {
    if (this.due.size === 0) {
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      return;
    }
    if (this.timer) return;
    const [first] = this.due.values();
    this.timer = setTimeout(() => {
      this.timer = null;
      const at = now();
      for (const [key, due] of this.due) {
        if (due > at) break;
        this.due.delete(key);
        this.gone(key);
      }
      this.arm();
    }, Math.max(1, Math.ceil(first! - now())));
    // Where a timer can hold a process open (Node: the tests), this one does not.
    (this.timer as { unref?: () => void }).unref?.();
  }
}
