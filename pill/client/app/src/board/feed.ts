// What the stream holds: messages in seq order, each with its drawn height,
// summed in a Fenwick tree, and the revision each copy was read at. Nothing
// here is reactive; the screen bumps one signal when it changes and reads
// the range to draw.

import type { Row } from "@pill/sync";
import { Fenwick } from "./fenwick";

/** A message as the board sends it (`BoardPost`, snake_case). */
export type Msg = Row & { seq: number };

export const seqOf = (m: Row): number => Number(m.seq ?? 0);
/** The seq of the thread a message is in: its root's. */
export const rootOf = (m: Row): number => Number(m.root_seq ?? m.seq ?? 0);

/**
 * Whether `next` (read at `nextRev`) may take the place of `held` (read at
 * `heldRev`), the same message. A removed copy is never put back by one
 * that is not; an older edit (`revision`) never wins over a newer one; at
 * the same edit, a copy read at an older revision of the hub does not
 * either. A revision of 0 is not known and does not decide.
 */
export function newer(next: Row, nextRev: number, held: Row, heldRev: number): boolean {
  if (held.deleted && !next.deleted) return false;
  if (next.deleted && !held.deleted) return true;
  const a = Number(next.revision ?? 0);
  const b = Number(held.revision ?? 0);
  if (a !== b) return a > b;
  return !(nextRev > 0 && heldRev > 0 && nextRev < heldRev);
}

export interface Range {
  start: number;
  end: number;
  /** Heights above `start` and from `end` on. */
  above: number;
  below: number;
}

export const NO_RANGE: Range = { start: 0, end: 0, above: 0, below: 0 };

export class Feed {
  items: Msg[] = [];
  private fw = new Fenwick();
  /**
   * Measured heights by seq: for the rows held, and for rows let go, so a
   * scope that comes back (or a jump to a message) lands where it is drawn.
   * At most `keep` are kept; past it the heights of rows not held go first.
   */
  private measured = new Map<number, number>();
  /** The hub's revision each held copy was read at. */
  private revs = new Map<number, number>();
  private sum = 0;
  private count = 0;
  constructor(
    private guess = 28,
    private keep = 12_000,
  ) {}

  /** The height a row not drawn yet is taken to have: the mean of those measured. */
  estimate(): number {
    return this.count ? this.sum / this.count : this.guess;
  }

  private heightOf(m: Msg): number {
    return this.measured.get(m.seq) ?? this.estimate();
  }

  private rebuild(): void {
    this.fw.build(this.items.map((m) => this.heightOf(m)));
  }

  /** A row gone from the board: what was kept for it goes too. */
  private forget(seq: number): void {
    const h = this.measured.get(seq);
    if (h !== undefined) {
      this.measured.delete(seq);
      this.sum -= h;
      this.count -= 1;
    }
    this.revs.delete(seq);
  }

  /** Past `keep` heights, those of rows not held go, the earliest measured first. */
  private prune(): void {
    if (this.measured.size <= this.keep) return;
    const held = new Set(this.items.map((m) => m.seq));
    for (const [seq, h] of this.measured) {
      if (this.measured.size <= this.keep) break;
      if (held.has(seq)) continue;
      this.measured.delete(seq);
      this.sum -= h;
      this.count -= 1;
    }
  }

  /** Nothing drawn, while a reload is read; what was measured stays for the rows that come back. */
  clear(): void {
    this.items = [];
    this.revs.clear();
    this.rebuild();
  }

  /** These rows, read at `rev`, in place of what was held. */
  reset(rows: Msg[], rev = 0): void {
    this.items = rows.slice().sort((a, b) => a.seq - b.seq);
    this.revs.clear();
    for (const m of this.items) this.revs.set(m.seq, rev);
    this.prune();
    this.rebuild();
  }

  get length(): number {
    return this.items.length;
  }
  first(): number {
    return this.items[0]?.seq ?? 0;
  }
  last(): number {
    return this.items[this.items.length - 1]?.seq ?? 0;
  }
  /** The revision the held copy of `seq` was read at; 0 when not held or not known. */
  revOf(seq: number): number {
    return this.revs.get(seq) ?? 0;
  }
  /** How many heights are kept: never more than the rows held, but across a clear. */
  get measuredSize(): number {
    return this.measured.size;
  }

  indexOf(seq: number): number {
    let lo = 0;
    let hi = this.items.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const s = this.items[mid]!.seq;
      if (s === seq) return mid;
      if (s < seq) lo = mid + 1;
      else hi = mid - 1;
    }
    return -1;
  }

  /** Whether a held copy of this message is newer than `m` read at `rev`: then `m` is left out. */
  stale(m: Msg, rev = 0): boolean {
    const at = this.indexOf(m.seq);
    return at >= 0 && !newer(m, rev, this.items[at]!, this.revOf(m.seq));
  }

  /** Older rows put in at the top; the summed height they add. */
  prepend(rows: Msg[], rev = 0): number {
    const first = this.first();
    const older = rows.filter((m) => !this.items.length || m.seq < first).sort((a, b) => a.seq - b.seq);
    if (!older.length) return 0;
    const added = older.reduce((s, m) => s + this.heightOf(m), 0);
    this.items = older.concat(this.items);
    for (const m of older) this.revs.set(m.seq, rev);
    this.rebuild();
    return added;
  }

  /**
   * A message new or changed, read at `rev`: appended past the end, put in
   * its place, or left out when it is older than what is held (the next
   * older page has it) or a held copy is newer.
   */
  upsert(m: Msg, rev = 0): "added" | "changed" | "skipped" | "stale" {
    const n = this.items.length;
    if (!n || m.seq > this.items[n - 1]!.seq) {
      this.items.push(m);
      this.revs.set(m.seq, rev);
      this.fw.push(this.heightOf(m));
      return "added";
    }
    const at = this.indexOf(m.seq);
    if (at >= 0) {
      if (!newer(m, rev, this.items[at]!, this.revOf(m.seq))) return "stale";
      this.items[at] = m;
      this.revs.set(m.seq, Math.max(rev, this.revOf(m.seq)));
      return "changed";
    }
    if (m.seq < this.items[0]!.seq) return "skipped";
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.items[mid]!.seq < m.seq) lo = mid + 1;
      else hi = mid;
    }
    this.items.splice(lo, 0, m);
    this.revs.set(m.seq, rev);
    this.rebuild();
    return "added";
  }

  remove(seq: number): boolean {
    const at = this.indexOf(seq);
    if (at < 0) return false;
    this.items.splice(at, 1);
    this.forget(seq);
    this.rebuild();
    return true;
  }

  /** Drops the oldest rows past `most`; the summed height taken off the top. */
  trim(most: number): number {
    const over = this.items.length - most;
    if (over <= 0) return 0;
    const gone = this.fw.prefix(over);
    for (const m of this.items.slice(0, over)) this.revs.delete(m.seq);
    this.items = this.items.slice(over);
    this.prune();
    this.rebuild();
    return gone;
  }

  /** Drops the newest rows past `most`; how many went. */
  trimNewest(most: number): number {
    const over = this.items.length - most;
    if (over <= 0) return 0;
    for (const m of this.items.slice(most)) this.revs.delete(m.seq);
    this.items = this.items.slice(0, most);
    this.prune();
    this.rebuild();
    return over;
  }

  /** A drawn row's height; the difference from what was counted. */
  measure(seq: number, height: number): { index: number; delta: number } {
    const index = this.indexOf(seq);
    if (index < 0 || height <= 0) return { index, delta: 0 };
    const had = this.measured.get(seq);
    if (had === undefined) {
      this.sum += height;
      this.count += 1;
    } else this.sum += height - had;
    this.measured.set(seq, height);
    const was = this.fw.get(index);
    if (Math.abs(was - height) < 0.5) return { index, delta: 0 };
    this.fw.set(index, height);
    return { index, delta: height - was };
  }

  top(index: number): number {
    return this.fw.prefix(index);
  }
  total(): number {
    return this.fw.total();
  }

  /**
   * The rows to draw for a view of `height` at `scrollTop`: what shows plus
   * `over` pixels either side, at most `most` rows.
   */
  range(scrollTop: number, height: number, over: number, most: number): Range {
    const n = this.items.length;
    if (!n) return NO_RANGE;
    const top = Math.max(0, scrollTop);
    const vs = this.fw.find(top);
    const ve = Math.min(n, this.fw.find(top + height) + 1);
    let start = this.fw.find(top - over);
    let end = Math.min(n, this.fw.find(top + height + over) + 1);
    if (end - start > most) {
      const spare = Math.max(0, most - (ve - vs));
      start = Math.max(start, vs - Math.floor(spare / 2));
      end = Math.min(end, start + most);
      if (end - start < most) start = Math.max(0, end - most);
    }
    return { start, end, above: this.fw.prefix(start), below: this.fw.total() - this.fw.prefix(end) };
  }
}
