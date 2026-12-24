// What the client holds of each thread: one run of pieces with no gap
// (`sync.md`, "What a client holds of a thread"), text joined block by
// block, bounded in memory and on the device.

import { firstOf, startOf } from "./frames.js";
import type { Piece, Pieces } from "./frames.js";

/**
 * The live tail of a thread put aside while a window away from it is on screen (`Run.detached`): pieces that come
 * live keep going to it, so jumping back to the latest loses none of them.
 */
export interface ParkedTail {
  after: number;
  last: number;
  pieces: Piece[];
  bytes: number;
}

/** One thread's run. */
export interface Run {
  thread: string;
  /** The number of the stored piece before the first held. */
  after: number;
  /** The number of the last stored piece held; `after` when none is. */
  last: number;
  /** Joined pieces, in the order they are drawn. */
  pieces: Piece[];
  /** Roughly the bytes the pieces take. */
  bytes: number;
  /** Pieces come one by one: the hub has the thread as on screen. */
  live: boolean;
  /** When it was last touched, to choose which runs to let go. */
  touched: number;
  /**
   * The run is a window of the thread away from its live tail (a jump far back): `after` and `last` are the window's,
   * and the live tail is kept in `parkedTail` until the window reads on into it or the reader jumps to the latest.
   */
  detached?: boolean;
  /** Stored pieces numbered at or below `after` are left to ask for. */
  hasOlder?: boolean;
  /** Of a detached window: stored pieces between `last` and the parked tail are left to ask for. */
  hasNewer?: boolean;
  parkedTail?: ParkedTail;
}

/** Pieces and their bytes: a run, a parked tail, or a page being put together. */
interface Held {
  pieces: Piece[];
  bytes: number;
}

export interface Bounds {
  /** A run of a thread not on screen: kept to about this many bytes. */
  screenful: number;
  /** A run of a thread on screen. */
  onScreen: number;
  /** Runs held at most; those not warm and not on screen go first. */
  runs: number;
}

export const BOUNDS: Bounds = { screenful: 64 * 1024, onScreen: 4 * 1024 * 1024, runs: 128 };

function size(p: Piece): number {
  let n = 48;
  const e = p.entry as { text?: unknown } | undefined;
  if (e) n += typeof e.text === "string" ? e.text.length * 2 + 32 : 96;
  if (p.turn) n += 48;
  if (p.ask) n += 256;
  return n;
}

function joinable(p: Piece): string | null {
  if (p.turn || p.ask || !p.entry) return null;
  const kind = p.entry.kind;
  return kind === "text" || kind === "thinking" ? (kind as string) : null;
}

/**
 * A piece that takes its block's words back (`retract`): every text and thinking piece of that block the run holds
 * goes, wherever it is; a piece of any other kind stays. The piece itself is kept, so the run still says it was taken
 * back: older pieces put in front of the run later (a page) are pushed before it again and go too, and a run read
 * live, read afresh or read back page by page holds the same words. Said of a block one after another, it is held once.
 */
function retract(run: Held, p: Piece) {
  if (p.block) {
    const kept: Piece[] = [];
    for (const q of run.pieces) {
      if (q.block === p.block && joinable(q)) run.bytes -= size(q);
      else kept.push(q);
    }
    run.pieces = kept;
  }
  const tail = run.pieces[run.pieces.length - 1];
  if (tail?.retract && tail.block === p.block && tail.seq + 1 === firstOf(p)) {
    run.pieces[run.pieces.length - 1] = { ...tail, first: firstOf(tail), seq: p.seq };
    return;
  }
  run.pieces.push(p);
  run.bytes += size(p);
}

/**
 * Adds `p` after the run's last piece: text joins the text of its block; a
 * piece of another kind replaces the earlier piece of its block, wherever it
 * is. Blocks need not come in order (calls run side by side, and a
 * subagent's call is said again long after the blocks begun since), so the
 * whole run is looked through: a block is never held twice.
 */
function push(run: Held, p: Piece) {
  if (p.retract) return retract(run, p);
  const tail = run.pieces[run.pieces.length - 1];
  const kind = joinable(p);
  if (tail && kind && joinable(tail) === kind && tail.block === p.block && tail.seq + 1 === firstOf(p)) {
    const text = ((tail.entry!.text as string) ?? "") + ((p.entry!.text as string) ?? "");
    // `at` stays the first piece's, as the hub joins them (`sync.md`, `Piece::join`): a block reads the same however
    // it was loaded.
    const joined: Piece = { ...tail, first: firstOf(tail), seq: p.seq, open: p.open, entry: { ...tail.entry!, text } };
    if (!joined.open) delete joined.open;
    run.bytes += size(joined) - size(tail);
    run.pieces[run.pieces.length - 1] = joined;
    return;
  }
  if (!kind && p.entry) {
    for (let i = run.pieces.length - 1; i >= 0; i--) {
      const q = run.pieces[i]!;
      if (q.block !== p.block) continue;
      if (!joinable(q) && q.entry) {
        // A call that returns replaces its running piece, and keeps when it started.
        const first = Math.min(startOf(q), startOf(p));
        const next: Piece = first < p.at ? { ...p, firstAt: first } : p;
        run.bytes += size(next) - size(q);
        run.pieces[i] = next;
        return;
      }
    }
  }
  run.pieces.push(p);
  run.bytes += size(p);
}

/**
 * `front` followed by `back`, as one run: the text of a block may run on from one into the other, and a piece of
 * `back` replaces the earlier piece of its block in `front` (as a page put in front of a run).
 */
function joined(front: Piece[], back: Piece[]): Held {
  const out: Held = { pieces: [], bytes: 0 };
  for (const p of front) push(out, p);
  if (back.length) {
    const head = back[0]!;
    push(out, { ...head, first: firstOf(head) });
    for (let i = 1; i < back.length; i++) push(out, back[i]!);
  }
  return out;
}

/** Whether a piece holds stored pieces on both sides of `seq`: a run cannot be cut there. */
const straddles = (p: Piece, seq: number) => firstOf(p) <= seq && p.seq > seq;

/** The stored piece a run is at with its live pieces: the parked tail's last while a window is on screen. */
export function liveLast(run: Run): number {
  return run.detached && run.parkedTail ? run.parkedTail.last : run.last;
}

/** What a frame did to a thread. */
export type Took = "appended" | "anew" | "older" | "ignored" | "window" | "newer" | "latest";

/** Which end of a run grew: the other end gives way when it is over its bound. */
type Grew = "older" | "newer";

export class Threads {
  readonly runs = new Map<string, Run>();
  /** Threads on screen, and kept warm by the hub. */
  readonly onScreen = new Set<string>();
  warm: string[] = [];
  private warmSet = new Set<string>();
  /** Runs changed since the last save, and runs let go. */
  readonly dirty = new Set<string>();
  readonly dropped = new Set<string>();
  bounds: Bounds;
  /** How often a run started anew: a hole, or a thread the client did not hold. */
  anew = 0;
  /**
   * The hub says `has_older` exactly (it reads windows, `page_window`): a page that does not say it reaches the
   * thread's start, whatever its `after`. Otherwise older pieces are left while `after` is above zero.
   */
  exactOlder = false;

  constructor(bounds: Bounds = BOUNDS) {
    this.bounds = bounds;
  }

  run(thread: string): Run | undefined {
    return this.runs.get(thread);
  }

  private make(thread: string, after: number): Run {
    const run: Run = { thread, after, last: after, pieces: [], bytes: 0, live: false, touched: Date.now(), detached: false };
    this.runs.set(thread, run);
    this.dropped.delete(thread);
    return run;
  }

  /** The last piece held of each thread, for a hello's `tails`. */
  tails(most = 256): Record<string, number> {
    const out: Record<string, number> = {};
    const runs = [...this.runs.values()].filter((r) => liveLast(r) > 0).sort((a, b) => b.touched - a.touched);
    for (const run of runs.slice(0, most)) out[run.thread] = liveLast(run);
    return out;
  }

  /** Rule 1: a `pieces` frame with no `req`. */
  takePieces(frame: Pieces): Took {
    let run = this.runs.get(frame.thread);
    if (run?.detached && run.parkedTail) {
      // A window is on screen: the live tail goes on, put aside.
      let tail = run.parkedTail;
      let took: Took = "appended";
      if (frame.after !== tail.last) {
        this.anew++;
        tail = run.parkedTail = { after: frame.after, last: frame.after, pieces: [], bytes: 0 };
        took = "anew";
      }
      for (const p of frame.pieces) push(tail, p);
      if (frame.pieces.length) tail.last = frame.pieces[frame.pieces.length - 1]!.seq;
      if (frame.live) run.live = true;
      run.touched = Date.now();
      this.dirty.add(run.thread);
      if (!this.bridge(run)) this.trim(run, "newer");
      return took;
    }
    let took: Took = "appended";
    if (!run || frame.after !== run.last) {
      // The run starts anew.
      if (run) this.anew++;
      run = this.make(frame.thread, frame.after);
      took = "anew";
    }
    for (const p of frame.pieces) push(run, p);
    if (frame.pieces.length) run.last = frame.pieces[frame.pieces.length - 1]!.seq;
    if (frame.live) run.live = true;
    run.touched = Date.now();
    this.trim(run);
    this.dirty.add(run.thread);
    return took;
  }

  /** Rule 2: one stored piece of a thread on screen. */
  takePiece(thread: string, p: Piece): Took {
    const run = this.runs.get(thread);
    const tail = run?.detached ? run.parkedTail : undefined;
    if (run && tail) {
      if (p.seq !== tail.last + 1) return "ignored";
      push(tail, p);
      tail.last = p.seq;
      run.touched = Date.now();
      this.trim(run, "newer");
      this.dirty.add(thread);
      return "appended";
    }
    if (!run || p.seq !== run.last + 1) return "ignored";
    push(run, p);
    run.last = p.seq;
    run.touched = Date.now();
    this.trim(run);
    this.dirty.add(thread);
    return "appended";
  }

  /** An answer to `page`: older pieces, put in front. It never changes `last`. */
  takeOlder(frame: Pieces): Took {
    const run = this.runs.get(frame.thread);
    if (!run || frame.pieces.length === 0) {
      if (run && frame.after < run.after && run.pieces.length === 0) run.after = frame.after;
      // Nothing before the run: an exact hub says whether anything is left at all.
      if (run && frame.after <= run.after) run.hasOlder = this.exactOlder ? !!frame.has_older : run.after > 0;
      return run ? "older" : "ignored";
    }
    const lastOfPage = frame.pieces[frame.pieces.length - 1]!.seq;
    if (lastOfPage !== run.after) return "ignored"; // not the pieces just before the run
    const older: Run = { ...run, pieces: [], bytes: 0 };
    for (const p of frame.pieces) push(older, p);
    // The text of a block may run on from the page into the run, and a
    // piece the run holds replaces the page's earlier piece of its block.
    const rest = run.pieces;
    if (rest.length) {
      const head = rest[0]!;
      push(older, { ...head, first: firstOf(head) });
      for (let i = 1; i < rest.length; i++) push(older, rest[i]!);
    }
    run.pieces = older.pieces;
    run.bytes = older.bytes;
    run.after = frame.after;
    run.hasOlder = this.exactOlder ? !!frame.has_older : frame.after > 0;
    run.touched = Date.now();
    this.dirty.add(run.thread);
    // A window keeps within its bound by letting its newer end go; a run at the live tail is trimmed as it was.
    if (run.detached) this.trim(run, "older");
    return "older";
  }

  /**
   * The answer to a jump far back (`page` `around`): the window becomes what is on screen, and the live tail is put
   * aside in `parkedTail` (if it is not already, from an earlier jump) where live pieces keep coming. A window that
   * reaches the parked tail joins it at once.
   */
  takeWindow(frame: Pieces): Took {
    const run = this.runs.get(frame.thread);
    if (!run) return "ignored";
    if (!run.detached || !run.parkedTail) {
      run.parkedTail = { after: run.after, last: run.last, pieces: run.pieces, bytes: run.bytes };
      run.detached = true;
    }
    const window: Held = { pieces: [], bytes: 0 };
    for (const p of frame.pieces) push(window, p);
    run.pieces = window.pieces;
    run.bytes = window.bytes;
    run.after = frame.after;
    run.last = frame.pieces.length ? frame.pieces[frame.pieces.length - 1]!.seq : frame.after;
    run.hasOlder = !!frame.has_older;
    run.hasNewer = !!frame.has_newer || run.last < run.parkedTail.after;
    run.touched = Date.now();
    this.dirty.add(run.thread);
    if (this.bridge(run)) return "latest";
    this.trim(run, "newer");
    return "window";
  }

  /**
   * An answer to `page` `after` of a detached window: newer pieces, put after it. A window read on to the parked
   * tail joins it, and the run is at the live tail again.
   */
  takeNewer(frame: Pieces): Took {
    const run = this.runs.get(frame.thread);
    if (!run?.detached || !run.parkedTail || frame.after !== run.last) return "ignored";
    for (const p of frame.pieces) push(run, p);
    if (frame.pieces.length) run.last = frame.pieces[frame.pieces.length - 1]!.seq;
    run.hasNewer = !!frame.has_newer || run.last < run.parkedTail.after;
    run.touched = Date.now();
    this.dirty.add(run.thread);
    if (this.bridge(run)) return "latest";
    this.trim(run, "newer");
    return "newer";
  }

  /** Back to the live tail at once: the window goes, and the parked tail (with every piece that came live) is the run. */
  jumpToLatest(thread: string): Took {
    const run = this.runs.get(thread);
    if (!run?.detached || !run.parkedTail) return "ignored";
    const tail = run.parkedTail;
    this.attach(run, tail.after, tail.last, { pieces: tail.pieces, bytes: tail.bytes });
    return "latest";
  }

  /** Whether the run is a detached window that has read on to (or into) its parked tail; if so, they are joined. */
  bridge(run: Run): boolean {
    const tail = run.parkedTail;
    if (!run.detached || !tail || run.last < tail.after) return false;
    if (run.last >= tail.last) {
      // The window holds all the tail did, and perhaps more: it is the run.
      this.attach(run, run.after, run.last, { pieces: run.pieces, bytes: run.bytes });
      return true;
    }
    if (run.last === tail.after) {
      this.attach(run, run.after, tail.last, joined(run.pieces, tail.pieces));
      return true;
    }
    // They overlap: cut where neither holds a piece across the cut. The window whole and the tail after it first.
    if (!tail.pieces.some((p) => straddles(p, run.last))) {
      const back = tail.pieces.filter((p) => firstOf(p) > run.last);
      this.attach(run, run.after, tail.last, joined(run.pieces, back));
      return true;
    }
    if (!run.pieces.some((p) => straddles(p, tail.after))) {
      const front = run.pieces.filter((p) => p.seq <= tail.after);
      this.attach(run, run.after, tail.last, joined(front, tail.pieces));
      return true;
    }
    // No cut keeps both whole (stored numbers with gaps): the live tail wins, as a jump to the latest.
    this.attach(run, tail.after, tail.last, { pieces: tail.pieces, bytes: tail.bytes });
    return true;
  }

  /** The run is at the live tail again, holding `held`. */
  private attach(run: Run, after: number, last: number, held: Held) {
    run.pieces = held.pieces;
    run.bytes = held.bytes;
    run.after = after;
    run.last = last;
    run.detached = false;
    run.hasOlder = after > 0;
    run.hasNewer = false;
    delete run.parkedTail;
    run.touched = Date.now();
    this.dirty.add(run.thread);
    this.trim(run);
  }

  /** The hub's list of warm threads. */
  setWarm(threads: string[]): void {
    this.warm = threads;
    this.warmSet = new Set(threads);
    this.letGo();
  }

  isWarm(thread: string): boolean {
    return this.warmSet.has(thread);
  }

  /** A thread came on screen, or left it. */
  show(thread: string, on: boolean): void {
    if (on) this.onScreen.add(thread);
    else {
      this.onScreen.delete(thread);
      // Off the screen, a thread is its live tail again: that is what is kept warm and on the device.
      this.jumpToLatest(thread);
      const run = this.runs.get(thread);
      if (run) {
        run.live = false;
        this.trim(run);
      }
      this.letGo();
    }
  }

  /**
   * Keeps a run within its bound: the oldest pieces go first, the last always stays. A detached window and its
   * parked tail share the bound: the tail keeps to a quarter of it (a screenful at least), its oldest going first,
   * and the window to the rest, giving way at the end away from where it `grew`.
   */
  private trim(run: Run, grew: Grew = "newer") {
    const most = this.onScreen.has(run.thread) ? this.bounds.onScreen : this.bounds.screenful;
    const tail = run.detached ? run.parkedTail : undefined;
    if (tail) {
      const tailMost = Math.min(most, Math.max(this.bounds.screenful, Math.floor(most / 4)));
      if (dropFront(tail, tailMost)) {
        this.dirty.add(run.thread);
        if (run.last < tail.after) run.hasNewer = true;
      }
      // The window's budget is fixed (the tail's share is already set aside), so live pieces coming into the tail
      // never take what the reader just read.
      const left = Math.max(0, most - tailMost);
      if (grew === "older") {
        if (dropBack(run, left)) {
          run.hasNewer = true;
          this.dirty.add(run.thread);
        }
      } else if (dropFront(run, left)) {
        run.hasOlder = true;
        this.dirty.add(run.thread);
      }
      return;
    }
    if (dropFront(run, most)) this.dirty.add(run.thread);
  }

  /** Lets go of runs past the bound: not on screen, not warm, the least touched first. */
  letGo(): void {
    if (this.runs.size <= this.bounds.runs) return;
    const spare = [...this.runs.values()]
      .filter((r) => !this.onScreen.has(r.thread) && !this.warmSet.has(r.thread))
      .sort((a, b) => a.touched - b.touched);
    for (const run of spare) {
      if (this.runs.size <= this.bounds.runs) break;
      this.runs.delete(run.thread);
      this.dirty.delete(run.thread);
      this.dropped.add(run.thread);
    }
  }

  /** A run as it is kept on the device: within a screenful. */
  forDisk(run: Run): Run {
    if (run.detached && run.parkedTail) {
      // A window is never kept: the device holds the live tail it was put aside for.
      const tail = run.parkedTail;
      run = { thread: run.thread, after: tail.after, last: tail.last, pieces: tail.pieces, bytes: tail.bytes, live: false, touched: run.touched };
    }
    if (run.bytes <= this.bounds.screenful) return { ...run, live: false };
    const copy: Run = { ...run, pieces: [...run.pieces], live: false };
    let bytes = copy.bytes;
    let drop = 0;
    while (drop < copy.pieces.length - 1 && bytes > this.bounds.screenful) bytes -= size(copy.pieces[drop++]!);
    copy.pieces = copy.pieces.slice(drop);
    copy.bytes = bytes;
    let low = Infinity;
    for (const p of copy.pieces) low = Math.min(low, firstOf(p));
    copy.after = Math.max(copy.after, low - 1);
    return copy;
  }

  /** Runs from the device. A run already held is newer and stays. */
  load(runs: Run[]): void {
    for (const run of runs) {
      if (this.runs.has(run.thread)) continue;
      const kept: Run = { ...run, live: false };
      delete kept.detached;
      delete kept.parkedTail;
      delete kept.hasNewer;
      this.runs.set(run.thread, kept);
    }
  }

  /** Forgets every run: the device was signed out. */
  clear(): void {
    this.runs.clear();
    this.dirty.clear();
    this.dropped.clear();
    this.warm = [];
    this.warmSet.clear();
  }

  /** Lines dropped: no thread is live until it is opened again. */
  offline(): void {
    for (const run of this.runs.values()) run.live = false;
  }

  memory(): number {
    let n = 0;
    for (const run of this.runs.values()) n += run.bytes + (run.detached ? (run.parkedTail?.bytes ?? 0) : 0);
    return n;
  }
}

/**
 * Lets the oldest pieces of a run or a parked tail go until it is within `most` bytes; the last always stays. `after`
 * is the stored piece before the first kept: a piece that replaced an earlier one of its block may sit before pieces
 * with smaller numbers, so everything below the smallest kept is let go.
 */
function dropFront(run: Held & { after: number }, most: number): boolean {
  if (run.bytes <= most) return false;
  let drop = 0;
  let bytes = run.bytes;
  while (drop < run.pieces.length - 1 && bytes > most) bytes -= size(run.pieces[drop++]!);
  if (drop === 0) return false;
  const kept = run.pieces.slice(drop);
  let low = Infinity;
  for (const p of kept) low = Math.min(low, firstOf(p));
  run.pieces = kept;
  run.bytes = bytes;
  run.after = Math.max(run.after, low - 1);
  return true;
}

/**
 * Lets the newest pieces of a detached window go until it is within `most` bytes; the first always stays. `last` is
 * the stored piece before the first let go: a later page asks from there, and a piece it brings again replaces the
 * one kept of its block.
 */
function dropBack(run: Run, most: number): boolean {
  if (run.bytes <= most) return false;
  let keep = run.pieces.length;
  let bytes = run.bytes;
  while (keep > 1 && bytes > most) bytes -= size(run.pieces[--keep]!);
  if (keep === run.pieces.length) return false;
  let low = Infinity;
  for (const p of run.pieces.slice(keep)) low = Math.min(low, firstOf(p));
  run.pieces = run.pieces.slice(0, keep);
  run.bytes = bytes;
  run.last = Math.max(run.after, Math.min(run.last, low - 1));
  return true;
}
