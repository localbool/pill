// The hub's record of the decided asks a thread keeps a receipt of (`AskReceipt.tsx`). A long thread holds dozens, and a
// remount, a second pane or a hover card may want the same one at once, so what is kept is used first, one ask is read
// once whoever asks, and a few at a time go out, never one read per receipt in a burst. Only a receipt near the screen
// asks at all.

import type { Row } from "@pill/sync";
import { fetchAsk, keptAsk, keptSince } from "./askRow";

/** Reads out at once, over every thread shown. */
export const AT_ONCE = 4;
/** How long a kept record is taken as it is. Older, it still shows at once, and is read again behind that. */
export const FRESH_MS = 60_000;

type Going = { read: Promise<Row | null>; started: boolean; after?: Promise<Row | null> };
const going = new Map<string, Going>();
const line: Array<() => void> = [];
let out = 0;

function next(): void {
  while (out < AT_ONCE && line.length) {
    out++;
    line.shift()!();
  }
}

/**
 * The hub's record of `id`, or null for none the member may see. `after`: read from now on, for an answer the hub has just
 * taken (a read already out may predate it); one still waiting its turn will do.
 */
export function receiptRow(id: string, after = false): Promise<Row | null> {
  const on = going.get(id);
  if (on) {
    if (!after || !on.started) return on.read;
    const again = () => receiptRow(id, true);
    return (on.after ??= on.read.then(again, again));
  }
  if (!after) {
    const had = keptAsk(id);
    if (had && keptSince(id) < FRESH_MS) return Promise.resolve(had);
  }
  const g: Going = { started: false, read: undefined as unknown as Promise<Row | null> };
  g.read = new Promise<Row | null>((done, failed) => {
    line.push(() => {
      g.started = true;
      const ended = () => {
        out--;
        if (going.get(id) === g) going.delete(id);
        next();
      };
      fetchAsk(id, after ? "fresh" : "again").then(
        (row) => (ended(), done(row)),
        (why) => (ended(), failed(why)),
      );
    });
  });
  going.set(id, g);
  next();
  return g.read;
}
