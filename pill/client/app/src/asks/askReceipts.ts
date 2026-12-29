// The hub's record of the decided asks a thread keeps a receipt of (`AskReceipt.tsx`). A long thread holds dozens, and a
// remount, a second pane or a hover card may want the same one at once, so what is kept is used first, one ask is read
// once whoever asks, and a few at a time go out, never one read per receipt in a burst. Only a receipt near the screen
// asks at all.

import type { Row } from "@pill/sync";
import { onHubSwitch } from "../shell/hubSwitch";
import { fetchAsk, keptAsk, keptSince } from "./askRow";

/** Reads out at once, over every thread shown. */
export const AT_ONCE = 4;
/** How long a kept record is taken as it is. Older, it still shows at once, and is read again behind that. */
export const FRESH_MS = 60_000;

/** Who still wants a read: a receipt's signal, aborted once it has gone; `null` for one that never says. */
type Reader = AbortSignal | null;
type Going = {
  id: string;
  read: Promise<Row | null>;
  /** Its turn came: the hub is being asked. */
  started: boolean;
  /** Read from now on, for an answer the hub has just taken: one still waiting takes it on. */
  after: boolean;
  readers: Set<Reader>;
  /** The read after this one, for an answer taken once this one was out. */
  then?: { read: Promise<Row | null>; readers: Set<Reader> };
  run: () => void;
  failed: (why: unknown) => void;
};
const going = new Map<string, Going>();
let line: Going[] = [];
let out = 0;
/** A hub's worth of reads: one of an earlier hub's gives no place back in this one's. */
let era = 0;

const ELSEWHERE = () => new Error("the hub changed while it was read");

const wanted = (readers: ReadonlySet<Reader>): boolean => [...readers].some((r) => !r?.aborted);

function next(): void {
  while (out < AT_ONCE && line.length) {
    out++;
    line.shift()!.run();
  }
}

/** One more who wants it. The last of them gone, a read still waiting its turn is let go: the next thread's never wait behind it. */
function join(readers: Set<Reader>, reader: Reader, left?: () => void): void {
  if (readers.has(reader)) return;
  readers.add(reader);
  if (reader && left) reader.addEventListener("abort", left, { once: true });
}

function start(id: string, after: boolean, readers: Iterable<Reader>): Promise<Row | null> {
  const mine = era;
  const g = { id, started: false, after, readers: new Set<Reader>() } as Going;
  g.read = new Promise<Row | null>((done, failed) => {
    g.failed = failed;
    g.run = () => {
      g.started = true;
      /** Its place given back; false for one of an earlier hub's, whose answer is none of this one's. */
      const ended = (): boolean => {
        if (mine !== era) return false;
        out--;
        if (going.get(id) === g) going.delete(id);
        next();
        return true;
      };
      fetchAsk(id, g.after ? "fresh" : "again").then(
        (row) => (ended() ? done(row) : failed(ELSEWHERE())),
        (why) => (ended(), failed(why)),
      );
    };
  });
  for (const r of readers) wait(g, r);
  going.set(id, g);
  line.push(g);
  next();
  return g.read;
}

function wait(g: Going, reader: Reader): void {
  join(g.readers, reader, () => {
    if (g.started || wanted(g.readers)) return;
    line = line.filter((x) => x !== g);
    if (going.get(g.id) === g) going.delete(g.id);
  });
}

/**
 * The hub's record of `id`, or null for none the member may see. `after`: read from now on, for an answer the hub has just
 * taken (a read already out may predate it); one still waiting its turn will do. `reader`: aborted as who asked goes, so a
 * read nobody waits for any more never takes its turn (what it answered with then never settles).
 */
export function receiptRow(id: string, after = false, reader: Reader = null): Promise<Row | null> {
  const on = going.get(id);
  if (on) {
    if (!after || !on.started) {
      on.after ||= after;
      wait(on, reader);
      return on.read;
    }
    if (!on.then) {
      const readers = new Set<Reader>();
      const again = () => {
        if (!wanted(readers)) return null;
        const now = going.get(id);
        if (!now || (now.started && !now.after)) return start(id, true, readers);
        now.after = true;
        for (const r of readers) wait(now, r);
        return now.read;
      };
      on.then = { read: on.read.then(again, again), readers };
    }
    join(on.then.readers, reader);
    return on.then.read;
  }
  if (!after) {
    const had = keptAsk(id);
    if (had && keptSince(id) < FRESH_MS) return Promise.resolve(had);
  }
  return start(id, after, [reader]);
}

/** Another hub: nothing waits for the last one's, and a receipt still drawn is told its read failed, so it asks this one. */
function forgetReceipts(): void {
  const waiting = line;
  era++;
  out = 0;
  line = [];
  going.clear();
  for (const g of waiting) g.failed(ELSEWHERE());
}

onHubSwitch(forgetReceipts);
