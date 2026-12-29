// A model test (anomalyco/tear, `tear test`) of the relay pacer (`pace.ts`'s `Pacer`): seeded sequences of frames
// offered, answers, read receipts and their pongs, and new lines, against the real class. Small bounds (10 in flight,
// 16 a message, 2 small) so frames wait, go alone and use the small reserve within a dozen steps.
//
// What it holds the pacer to, all read from the pacer itself (no copy of its logic):
//   - relay-bound: what is in flight never passes what one message may cost the relay (`messageMost`), or the relay
//     would close the line.
//   - no-stall: a frame never waits while nothing is in flight (it would wait for an answer that can never come).
//   - fifo: small frames go on the line in the order they were offered, and so do the rest; none of the rest passes a
//     small one offered before it.
//   - no-starve: what passes a large frame that waits first costs at most the reserve (`MESSAGE_MOST - MOST`), and
//     what is left of the small one that reaches it.
//   - conservation: every frame offered (and not refused) has gone, waits, or was given back by a new line.
//   - too-large: a frame is refused exactly when it costs more than one message may.
//
// Planted bug (`--plant-bug`): `answer-forgets-queue`, an answer that frees only its own frame and never sends what
// waits (a `next()` left out of `answered`). It breaks no-stall within a few steps.
//
//   bash pill/scripts/tear-run.sh test pill/client/sync/test/tear-smoke.tear.ts --runs 200
//   bash pill/scripts/tear-run.sh test pill/client/sync/test/tear-smoke.tear.ts --plant-bug

import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";

import { Pacer } from "../src/pace.js";
import type { Turn } from "../src/pace.js";

const MOST = 10;
const MESSAGE_MOST = 16;
const SMALL = 2;
/** Frame costs: small, in the reserve, `MOST` itself, large enough to go alone, exactly `MESSAGE_MOST` (the largest
 *  that may go), and one that can never go. */
const COSTS = [1, 2, 4, 7, MOST, 12, MESSAGE_MOST, MESSAGE_MOST + 1] as const;
const BUG = "answer-forgets-queue";

/** The planted bug: an answer lets go of its own frame alone, and what waits is never sent. */
class AnswerForgetsQueue<T> extends Pacer<T> {
  override answered(key: string): void {
    this.unsent(key);
  }
}

type Act =
  | { op: "offer"; cost: number }
  | { op: "answer"; key: string }
  | { op: "receipt" }
  | { op: "pong" }
  | { op: "reset" };

type Reply = { offered: string; result: "go" | "wait" | "too_large" } | null;

interface Snap {
  inFlight: number;
  waiting: number;
  messageMost: number;
  /** Keys in the order they went on the line (offer said "go", or the pacer sent them as room came). */
  sent: string[];
  /** What each frame offered costs, by its number. */
  costs: number[];
  /** Keys given back by a new line. */
  returned: string[];
  /** How many offers the pacer took (not refused). */
  accepted: number;
  /** The read receipt asked for and not yet ponged. */
  receiptOut: boolean;
}

interface App {
  pacer: Pacer<string>;
  next: number;
  sent: string[];
  costs: number[];
  returned: string[];
  accepted: number;
  receipt: number | null;
}

const pacerHost = host<App, Act, Reply, Snap>({
  open(ctx) {
    const app: App = { pacer: null as unknown as Pacer<string>, next: 0, sent: [], costs: [], returned: [], accepted: 0, receipt: null };
    const go = (turn: Turn<string>) => {
      app.sent.push(turn.key);
      return true;
    };
    app.pacer = ctx.bug === BUG ? new AnswerForgetsQueue(go, MOST, MESSAGE_MOST, SMALL) : new Pacer(go, MOST, MESSAGE_MOST, SMALL);
    app.pacer.reset(true);
    return app;
  },
  act(app, a) {
    switch (a.op) {
      case "offer": {
        const key = `f${app.next++}`;
        app.costs.push(a.cost);
        const result = app.pacer.offer(key, a.cost, key);
        if (result !== "too_large") app.accepted += 1;
        if (result === "go") app.sent.push(key);
        return { offered: key, result };
      }
      case "answer":
        app.pacer.answered(a.key);
        return null;
      case "receipt":
        app.receipt = app.pacer.receipt() ?? app.receipt;
        return null;
      case "pong":
        if (app.receipt !== null) app.pacer.receipted(app.receipt);
        app.receipt = null;
        return null;
      case "reset":
        for (const turn of app.pacer.reset(true)) app.returned.push(turn.key);
        app.receipt = null;
        return null;
    }
  },
  observe: (app) => ({
    inFlight: app.pacer.inFlight,
    waiting: app.pacer.waiting,
    messageMost: app.pacer.messageMost,
    sent: [...app.sent],
    costs: [...app.costs],
    returned: [...app.returned],
    accepted: app.accepted,
    receiptOut: app.receipt !== null,
  }),
});

const indexOf = (key: string) => Number(key.slice(1));

export default test<Act, undefined, { pacer: typeof pacerHost }>({
  id: "pacer-relay-budget",
  description: "The relay pacer keeps in-flight bytes under the relay's bound, each lane in order, and never strands a frame",
  maxSteps: 14,
  bug: BUG,
  hosts: { pacer: pacerHost },
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.pacer;
    const out: Choice<Act>[] = COSTS.map((cost) => choice<Act>({ op: "offer", cost }, cost > MESSAGE_MOST ? 1 : 3));
    // Answer one of the last three frames sent: the newest frees everything before it, an older one only its own.
    for (const key of snap.sent.slice(-3)) out.push(choice<Act>({ op: "answer", key }, 3));
    if (snap.waiting > 0 && !snap.receiptOut) out.push(choice<Act>({ op: "receipt" }));
    if (snap.receiptOut) out.push(choice<Act>({ op: "pong" }, 2));
    out.push(choice<Act>({ op: "reset" }, 1));
    return out;
  },
  act(w, a) {
    w.hosts.pacer.send(a);
  },
  reply(w, sent, reply) {
    const a = sent.action as Act;
    if (a.op !== "offer" || !reply) return;
    const r = reply as NonNullable<Reply>;
    assert(
      (r.result === "too_large") === a.cost > w.snapshots.pacer.messageMost,
      "too-large",
      `a frame of ${a.cost} was answered ${r.result} (one message may cost at most ${w.snapshots.pacer.messageMost})`,
    );
  },
  check(w) {
    const s = w.snapshots.pacer;
    assert(s.inFlight <= s.messageMost, "relay-bound", `${s.inFlight} in flight, past ${s.messageMost}`);
    assert(!(s.waiting > 0 && s.inFlight === 0), "no-stall", `${s.waiting} frame(s) wait with nothing in flight`);
    /** The last small frame that went, the last large one, and the small ones gone since it. */
    let small = -1;
    let large = -1;
    let since: number[] = [];
    for (const n of s.sent.map(indexOf)) {
      const said = `frames went out of order: ${s.sent.join(", ")}`;
      if (s.costs[n]! <= SMALL) {
        assert(n > small && n > large, "fifo", said);
        small = n;
        since.push(n);
        continue;
      }
      assert(n > large, "fifo", said);
      const passed = since.filter((m) => m > n).reduce((sum, m) => sum + s.costs[m]!, 0);
      assert(passed < MESSAGE_MOST - MOST + SMALL, "no-starve", `small frames costing ${passed} passed f${n}: ${s.sent.join(", ")}`);
      large = n;
      since = [];
    }
    expect(s.sent.length + s.waiting + s.returned.length, "conservation").toEqual(s.accepted);
    w.collect(s.waiting > 0 ? "a frame waited" : "none waiting");
  },
});
