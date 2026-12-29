// The files asks pin, for their cards in a thread: every card that asks in the same turn is one read
// (`deliverables.pins { asks }`, at most 50 at a time), as the Inbox's list reads its notices' (`pinsOfNotice`).

import { readManyPins } from "../deliverables/hubBridge";
import type { DeliverablePinRecord } from "../deliverables/types";

type Pins = readonly DeliverablePinRecord[];
const AT_ONCE = 50;
const NONE: Pins = Object.freeze([]);
let waiting: Array<{ ask: string; done: (p: Pins) => void; failed: (why: unknown) => void }> = [];

export function pinsOfAsk(ask: string): Promise<Pins> {
  return new Promise((done, failed) => {
    waiting.push({ ask, done, failed });
    if (waiting.length > 1) return;
    queueMicrotask(() => {
      const now = waiting;
      waiting = [];
      const asks = [...new Set(now.map((w) => w.ask))];
      for (let i = 0; i < asks.length; i += AT_ONCE) {
        const some = asks.slice(i, i + AT_ONCE);
        const part = now.filter((w) => some.includes(w.ask));
        readManyPins({ asks: some }).then(
          (r) => {
            const by = new Map<string, Pins>();
            for (const x of r.pins ?? []) if (x.subject?.kind === "ask") by.set(x.subject.ask, x.deliverables ?? NONE);
            for (const w of part) w.done(by.get(w.ask) ?? NONE);
          },
          (why) => {
            for (const w of part) w.failed(why);
          },
        );
      }
    });
  });
}
